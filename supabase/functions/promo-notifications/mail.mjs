const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const money = (value) => Number(value ?? 0).toFixed(2);
const tableStyle = 'border-collapse:collapse;width:100%;max-width:600px;margin-bottom:20px;font-family:sans-serif;';
const cell = 'border:1px solid #cbd5e1;padding:10px;';
const footer = '<p style="color:#64748b;font-size:13px;margin-top:25px;">此郵件為系統自動發送，請勿直接回覆。如有任何疑問，請聯繫系統管理員。</p>';

function detailRow(label, value, emphasis = '') {
  return `<tr><td style="${cell}font-weight:bold;background:#f8fafc;width:120px;">${label}</td><td style="${cell}${emphasis}">${value}</td></tr>`;
}

export function buildNotification(kind, order) {
  const e = escapeHtml;
  const items = order.items || [];
  const taskId = e(order.task_id);
  const applicant = e(order.applicant_name);
  const total = money(order.total_amount);
  const lines = items.map((item, i) => `${i + 1}. ${item.item_name} x${item.quantity} - $${money(item.subtotal)}`).join('\n');
  const details = `<pre style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:15px;font-family:monospace;white-space:pre-wrap;font-size:14px;color:#334155;line-height:1.5;">${e(lines)}</pre>`;

  if (kind === 'submitted') {
    const address = e(order.applicant_email);
    const addressLink = validEmail(order.applicant_email)
      ? `<a href="mailto:${escapeHtml(encodeURIComponent(order.applicant_email).replace('%40', '@'))}">${address}</a>`
      : address;
    const summary = [
      detailRow('訂單單號', taskId, 'font-weight:bold;color:#4f46e5;'),
      detailRow('申請單位', `${e(order.department)} (代號: ${e(order.cost_center)})`),
      detailRow('申請人員', `${applicant} (員編: ${e(order.staff_id)})`),
      detailRow('聯絡分機', e(order.applicant_phone)),
      detailRow('電子信箱', addressLink),
      detailRow('領取事由', e(order.reason)),
      detailRow('總計金額', `$${total}`, 'color:#b91c1c;font-weight:bold;font-size:16px;'),
    ].join('\n');
    const rows = items.map(item => `
      <tr><td style="${cell}">${e(item.item_name)}</td>
      <td style="${cell}text-align:center;">$${money(item.unit_price)}</td>
      <td style="${cell}text-align:center;">${e(item.quantity)}</td>
      <td style="${cell}text-align:right;font-weight:bold;">$${money(item.subtotal)}</td></tr>`).join('\n');
    return {
      subject: `【公關品新訂單通知】 - ${order.task_id} - ${order.applicant_name}`,
      html: `
        <p>您好，系統收到一筆新的公關品申請單，詳細資訊如下：</p>
        <table style="${tableStyle}">
          <tr style="background:#f1f5f9;"><th style="${cell}text-align:left;width:120px;">項目</th><th style="${cell}text-align:left;">內容</th></tr>
          ${summary}
        </table>
        <h3 style="font-family:sans-serif;">📦 申請品項明細</h3>
        <table style="${tableStyle}">
          <thead><tr style="background:#f1f5f9;">
            <th style="${cell}text-align:left;">品名</th><th style="${cell}width:80px;">單價</th>
            <th style="${cell}width:80px;">數量</th><th style="${cell}text-align:right;width:100px;">小計</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <p style="margin-top:30px;font-family:sans-serif;">
          請登入後台管理系統進行審核：<br><br>
          <a href="https://luckyseal0923.github.io/PRRMS/admin.html" style="display:inline-block;background:#4f46e5;color:white;padding:12px 24px;text-decoration:none;border-radius:6px;font-weight:bold;">進入後台審核</a>
        </p>`,
    };
  }

  if (kind === 'exception') {
    return {
      subject: `【公關品申請異常通知】單號：${order.task_id} (申請人: ${order.applicant_name})`,
      html: `
        <p>您好，您申請的公關品（單號：${taskId}）目前被判定為<strong>「審核異常」</strong>，詳細說明如下：</p>
        <div style="background-color:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:15px;margin-bottom:20px;font-family:sans-serif;">
          <p style="margin:0;font-weight:bold;color:#991b1b;">⚠️ 審核意見與異常原因：</p>
          <p style="margin:5px 0 0;color:#7f1d1d;font-size:15px;">${e(order.review_comment || '未填寫詳細備註')}</p>
        </div>
        <p>您的原申請明細：</p>${details}
        <p>原申請總計金額：<strong>$${total}</strong></p>${footer}`,
    };
  }

  if (kind === 'ready') {
    return {
      subject: `【公關品領取通知】您的申請單已備妥，單號：${order.task_id}`,
      html: `
        <p>您好，您申請的公關品已經備妥囉！詳細領取說明如下：</p>
        <div style="background-color:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:15px;margin-bottom:20px;font-family:sans-serif;">
          <p style="margin:0;font-weight:bold;color:#166534;">📦 領取說明 / 管理員備註：</p>
          <p style="margin:5px 0 0;color:#14532d;font-size:15px;">${e(order.review_comment || '請於上班時間前往公共事務組領取您的公關品。')}</p>
        </div>
        <p>申請單資訊：</p><table style="${tableStyle}">
          ${detailRow('單號', taskId, 'font-weight:bold;color:#16a34a;')}
          ${detailRow('申請人', applicant)}
          ${detailRow('總金額', `$${total}`)}
        </table>
        <p>原申請明細：</p>${details}${footer}`,
    };
  }
  throw new Error('Unknown notification kind');
}

const encoder = new TextEncoder();
function base64(text) {
  let binary = '';
  for (const byte of encoder.encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encodeHeader(value) {
  const words = [];
  let word = '';
  for (const char of String(value).replace(/[\r\n]/g, ' ')) {
    if (encoder.encode(word + char).length > 42) {
      words.push(`=?UTF-8?B?${base64(word)}?=`);
      word = '';
    }
    word += char;
  }
  if (word) words.push(`=?UTF-8?B?${base64(word)}?=`);
  return words.join('\r\n ');
}

export function validEmail(address) {
  return typeof address === 'string' && address === address.trim() && address.length <= 254 &&
    /^[A-Za-z0-9!#$%&'*+/=?^_{}|~.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(address);
}

export function encodeMessage(to, subject, html, from) {
  const recipients = Array.isArray(to) ? to : [to];
  if (!recipients.length || !recipients.every(validEmail)) throw new Error('Invalid recipient');
  if (from && !validEmail(from)) throw new Error('Invalid sender');
  const headers = [
    ...(from ? [`From: ${encodeHeader('AI萬芳')} <${from}>`] : []),
    `To: ${recipients.join(', ')}`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
  ];
  const raw = headers.join('\r\n') + '\r\n\r\n' + base64(html).replace(/.{1,76}/g, '$&\r\n');
  return base64(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export class GmailDeliveryError extends Error {
  constructor(state, message) {
    super(message);
    this.state = state;
  }
}

export async function sendViaGmail({ clientId, clientSecret, refreshToken, to, subject, html, from }, fetcher = fetch) {
  const raw = encodeMessage(to, subject, html, from);
  if (!clientId || !clientSecret || !refreshToken) throw new GmailDeliveryError('failed', '缺少 Gmail 授權設定');
  const options = { method: 'POST', signal: AbortSignal.timeout(12000) };
  let tokenResponse;
  try {
    tokenResponse = await fetcher('https://oauth2.googleapis.com/token', {
      ...options,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token',
      }),
    });
  } catch {
    throw new GmailDeliveryError('retry', '暫時無法取得 Gmail 授權');
  }
  if (!tokenResponse.ok) {
    const status = tokenResponse.status;
    throw new GmailDeliveryError(status >= 500 || status === 429 ? 'retry' : 'failed', `Gmail 授權失敗 (${status})`);
  }
  const token = await tokenResponse.json().catch(() => null);
  if (!token?.access_token) throw new GmailDeliveryError('retry', 'Gmail 授權回應不完整');

  let response;
  try {
    response = await fetcher('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new GmailDeliveryError('uncertain', 'Gmail 寄送連線中斷，請核對寄件紀錄');
  }
  if (!response.ok) {
    const status = response.status;
    const state = status >= 500 || status === 408 ? 'uncertain' : status === 429 ? 'retry' : 'failed';
    throw new GmailDeliveryError(state, `Gmail 寄送回應 (${status})`);
  }
  const result = await response.json().catch(() => null);
  if (!result?.id) throw new GmailDeliveryError('uncertain', 'Gmail 未回傳郵件識別碼，請核對寄件紀錄');
  return result.id;
}
