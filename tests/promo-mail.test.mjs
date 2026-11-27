import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildNotification, encodeMessage, sendViaGmail} from '../supabase/functions/promo-notifications/mail.mjs';

const order = {task_id:'T-001', applicant_name:'小明', staff_id:'A001', applicant_phone:'123', applicant_email:'person@example.com', department:'教育部', cost_center:'D01', reason:'測試', total_amount:20, review_comment:'請聯絡', items:[{item_name:'<測試>', unit_price:10, quantity:2, subtotal:20}]};

test('三種通知保留原有資訊並跳脫輸入', () => {
  const submitted = buildNotification('submitted', order);
  assert.match(submitted.subject, /新訂單通知/);
  assert.match(submitted.html, /&lt;測試&gt;/);
  assert.match(submitted.html, /A001/);
  const ready = buildNotification('ready', order);
  assert.match(ready.html, /請聯絡/);
  assert.match(ready.html, /20\.00/);
  assert.match(buildNotification('exception', order).html, /審核異常/);
  assert.throws(() => buildNotification('invalid', order));
});

test('郵件使用 MIME 與 base64url，並拒絕標頭注入', () => {
  const raw = encodeMessage('recipient@example.com', '通知', '<p>您好</p>');
  const mime = Buffer.from(raw, 'base64url').toString();
  assert.match(mime, /To: recipient@example.com\r\n/);
  assert.match(mime, /Content-Transfer-Encoding: base64/);
  assert.throws(() => encodeMessage('a@example.com\r\nBcc: b@example.com', 'x', 'x'));
});

test('寄送前取得 Gmail 存取權杖並檢查失敗', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({url, options});
    return {ok: true, json: async () => calls.length === 1 ? {access_token:'test-token'} : {id:'message-id'}};
  };
  const id = await sendViaGmail({clientId:'client', clientSecret:'secret', refreshToken:'refresh', to:'a@example.com', subject:'測試', html:'<p>測試</p>'}, fetcher);
  assert.equal(id, 'message-id');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-token');
  await assert.rejects(() => sendViaGmail({clientId:'x',clientSecret:'x',refreshToken:'x',to:'a@example.com',subject:'x',html:'x'}, async () => ({ok:false,status:401})), /401/);
});
