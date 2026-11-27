import {test} from 'node:test';
import assert from 'node:assert/strict';
import {processNotifications} from '../supabase/functions/promo-notifications/worker.mjs';

const config = {clientId:'id', clientSecret:'secret', refreshToken:'refresh', from:'sender@example.com', canaryRecipient:'tester@example.com', adminRecipients:['manager@example.com']};
const order = {task_id:'123', applicant_name:'測試', applicant_email:'applicant@example.com', total_amount:0, items:[]};
function fakeDb(jobs) {
  const calls = [];
  return {calls, async rpc(name, args) { calls.push({name,args}); return {data:name === 'prrms_claim_notifications' ? jobs : true, error:null}; }};
}

test('新申請寄管理者，狀態通知寄申請人並記錄寄信結果', async () => {
  const db = fakeDb([{id:1,kind:'submitted',payload:order},{id:2,kind:'ready',payload:order}]);
  const sent = [];
  const result = await processNotifications(db, config, async p => {sent.push(p); return `id-${sent.length}`;});
  assert.deepEqual(sent.map(x=>x.to), [['manager@example.com'],['applicant@example.com']]);
  assert.deepEqual(result, {sent:2,failed:0,uncertain:0,retry:0});
  assert.deepEqual(db.calls.filter(x=>x.name==='prrms_finish_notification').map(x=>x.args.p_state), ['sent','sent']);
});

test('設定不完整不嘗試寄信；寄送不確定不自動重寄', async () => {
  const db = fakeDb([{id:1,kind:'ready',payload:order}]);
  let sends=0;
  await assert.rejects(processNotifications(db, {...config, refreshToken:''}, async ()=>{sends++;}), /通知設定不完整/);
  assert.equal(sends, 0);
  assert.equal(db.calls.length, 0);
  const db2 = fakeDb([{id:2,kind:'ready',payload:order}]);
  const result2 = await processNotifications(db2, config, async ()=>{throw Error('timeout');});
  assert.equal(result2.uncertain, 1);
  assert.equal(db2.calls.at(-1).args.p_state, 'uncertain');
});

test('正式收件者不會收到合成驗收信', async () => {
  const db = fakeDb(['submitted', 'ready', 'exception'].map((kind, index) => ({ id: index + 1, kind, payload: order, canary: true })));
  const sent = [];
  await processNotifications(db, config, async mail => { sent.push(mail); return 'message-id'; });
  assert.equal(sent.length, 3);
  for (const mail of sent) {
    assert.deepEqual(mail.to, ['tester@example.com']);
    assert.match(mail.subject, /^\[驗收測試\]/);
  }
});

test('無法保存結果時回報錯誤', async () => {
  const db = fakeDb([{id:1,kind:'ready',payload:order}]);
  const rpc = db.rpc.bind(db);
  db.rpc = async (name,args) => name === 'prrms_finish_notification' ? {error:{message:'error'}} : rpc(name,args);
  await assert.rejects(processNotifications(db, config, async ()=>'sent-id'), /無法記錄/);
});
