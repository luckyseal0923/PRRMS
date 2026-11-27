// 使用者在官方 Google 頁面授權。憑證只寫入工作區外的本機暫存目錄。
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [credentialFile, expectedSender] = process.argv.slice(2);
const sendScope = 'https://www.googleapis.com/auth/gmail.send';
if (!credentialFile || !expectedSender) {
  console.error('用法：node supabase/operations/authorize-gmail.mjs <Google 電腦版用戶端 JSON 路徑> <原 Gmail 寄件地址>');
  process.exit(2);
}

async function authorize() {
  const credentials = await readFile(credentialFile, 'utf8').then(JSON.parse).catch(() => null);
  const client = credentials?.installed;
  if (!client?.client_id?.endsWith('.apps.googleusercontent.com') || !client.client_secret) {
    throw new Error('請選擇 Google Auth Platform 下載的電腦版用戶端 JSON');
  }
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  let redirect;
  let complete;
  let fail;
  let browserResponse;
  const callback = new Promise((resolve, reject) => { complete = resolve; fail = reject; });
  const showResult = (status, message) => {
    browserResponse?.writeHead(status, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    }).end(message);
  };
  const listener = createServer((req, res) => {
    let url;
    try {
      url = new URL(req.url, redirect);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (req.method !== 'GET' || url.pathname !== '/oauth/callback' || url.searchParams.get('state') !== state) {
      res.writeHead(404).end();
      return;
    }
    if (browserResponse) {
      res.writeHead(409).end();
      return;
    }
    browserResponse = res;
    const code = url.searchParams.get('code');
    if (code) complete(code);
    else fail(new Error('Google 授權未完成'));
  });
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  redirect = 'http://127.0.0.1:' + listener.address().port + '/oauth/callback';
  const authorizeUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authorizeUrl.search = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: 'code',
    scope: 'openid email ' + sendScope, access_type: 'offline', prompt: 'consent', login_hint: expectedSender,
    state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }).toString();
  console.log('在瀏覽器開啟此 Google 授權網址並選用原本的寄件帳號：\n' + authorizeUrl);
  const deadline = setTimeout(() => fail(new Error('等待 Google 授權逾時')), 30 * 60 * 1000);

  try {
    const code = await callback;
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        code, client_id: client.client_id, client_secret: client.client_secret,
        code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!tokenResponse.ok) throw new Error('Google 未核發寄信授權');
    const token = await tokenResponse.json().catch(() => null);
    if (!token?.scope?.split(/\s+/).includes(sendScope)) {
      throw new Error('缺少 Gmail 寄信權限。請在 Google 授權頁允許「以您的名義傳送電子郵件」後再繼續。');
    }
    if (!token.refresh_token) {
      throw new Error('Google 未提供離線授權，無法設定自動寄信。');
    }
    const identityResponse = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: 'Bearer ' + token.access_token }, signal: AbortSignal.timeout(15000),
    });
    if (!identityResponse.ok) throw new Error('無法確認 Gmail 寄件帳號');
    const identity = await identityResponse.json().catch(() => null);
    if (!identity?.email_verified || identity.email?.toLowerCase() !== expectedSender.toLowerCase()) {
      throw new Error('此次 Google 授權的帳號不是原寄件帳號');
    }
    const directory = await mkdtemp(join(tmpdir(), 'prrms-gmail-'));
    const path = join(directory, 'gmail-secrets.env');
    const secrets = {
      GMAIL_CLIENT_ID: client.client_id,
      GMAIL_CLIENT_SECRET: client.client_secret,
      GMAIL_REFRESH_TOKEN: token.refresh_token,
      PRRMS_GMAIL_FROM: identity.email,
    };
    await writeFile(path, Object.entries(secrets).map(([key, value]) => key + '=' + JSON.stringify(value)).join('\n') + '\n', {
      mode: 0o600, flag: 'wx',
    });
    showResult(200, '已確認 Gmail 寄信與離線授權，可以交還瀏覽器控制。');
    console.log('已確認寄件帳號。請匯入 Supabase Secrets 後清除本機暫存檔：\n' + path);
  } catch (error) {
    showResult(400, error instanceof Error ? error.message : '無法完成 Google 授權');
    throw error;
  } finally {
    clearTimeout(deadline);
    listener.close();
  }
}

authorize().catch(error => {
  console.error('Gmail 設定停止：' + (error instanceof Error ? error.message : '無法完成授權'));
  process.exitCode = 1;
});
