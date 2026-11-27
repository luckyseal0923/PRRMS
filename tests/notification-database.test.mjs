import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { describe, it, before, after } from 'node:test';
import { processNotifications } from '../supabase/functions/promo-notifications/worker.mjs';

const require = createRequire(process.env.PRRMS_TEST_DEPS || import.meta.url);
const { PGlite } = require('@electric-sql/pglite');
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto');
const db = new PGlite({ extensions: { pgcrypto } });
const sql = async path => db.exec(await readFile(new URL('../' + path, import.meta.url), 'utf8'));
const rows = async (statement, params) => (await db.query(statement, params)).rows;
const fixture = [
  'QA-ORDER-1', '合成姓名', 'QA-STAFF', '0000', 'qa@example.com', '測試單位', 'QA',
  '測試事由', ['QA-ITEM'], [2], [18.5],
];
const submit = 'select public.prrms_submit_application($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)';
const update = 'select public.prrms_admin_update_order($1,$2,$3,$4,$5)';
const password = 'Qa-fixture-only-4gqA97';
let adminSession;

const workerClient = {
  async rpc(name, args) {
    if (name === 'prrms_claim_notifications') {
      return { data: await rows('select * from public.prrms_claim_notifications($1)', [args.p_limit]) };
    }
    if (name === 'prrms_mark_stale_notifications') {
      return { data: await rows('select public.prrms_mark_stale_notifications()') };
    }
    assert.equal(name, 'prrms_finish_notification');
    const [{ finished }] = await rows('select public.prrms_finish_notification($1,$2,$3,$4) as finished',
      [args.p_id, args.p_state, args.p_message_id, args.p_error]);
    return { data: finished };
  },
};
const config = {
  clientId: 'test-id', clientSecret: 'test-secret', refreshToken: 'test-refresh',
  from: 'sender@example.com', adminRecipients: ['first@example.com', 'second@example.com'],
  canaryRecipient: 'tester@example.com',
};

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema extensions;
    create extension pgcrypto with schema extensions;
    set search_path = public, extensions;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean);
    create table storage.objects (bucket_id text);
    alter table storage.objects enable row level security;
  `);
  await sql('supabase_setup.sql');
  await db.exec('grant all on all tables in schema public to anon, authenticated');
  await rows("insert into public.admin_accounts (username,password_hash,is_active) values ('qa-manager',extensions.crypt($1,extensions.gen_salt('bf')),true)", [password]);
  await db.exec("insert into public.items_list (item_id,item_name,price,inventory) values ('QA-ITEM','測試袋',18.50,5)");
  await sql('supabase/migrations/202611270001_notification_queue.sql');
  await sql('supabase/migrations/202611270002_notification_entry_points.sql');
});
after(() => db.close());

describe('PRRMS Supabase 通知切換', () => {
  it('試寄只使用合成通知，三種均獲接受才開放新版', async () => {
    const [acl] = await rows("select has_function_privilege('anon','public.prrms_begin_admin_session(text,text)','EXECUTE') as ready");
    assert.equal(acl.ready, false);
    await assert.rejects(sql('supabase/operations/enable.sql'), /需先驗證三種 Gmail 測試通知/);
    await db.exec('rollback');
    await assert.rejects(sql('supabase/operations/activate.sql'), /需先啟用新版介面/);
    await db.exec('rollback');
    await sql('supabase/operations/gmail-canary.sql');
    const sent = [];
    const result = await processNotifications(workerClient, config, async mail => {
      sent.push(mail);
      return 'test-id';
    });
    assert.equal(result.sent, 3);
    assert.deepEqual(sent.map(mail => mail.to), Array(3).fill(['tester@example.com']));
    await sql('supabase/operations/enable.sql');
    const [duringDeploy] = await rows(`
      select has_table_privilege('anon','public.applications','SELECT') as old_access,
        has_function_privilege('anon','public.prrms_list_application_status()','EXECUTE') as new_access,
        (select send_application_events from prrms_private.notification_settings where singleton) as new_mail
    `);
    assert.deepEqual(duringDeploy, { old_access: true, new_access: true, new_mail: true });
    await sql('supabase/operations/activate.sql');
    const [effective] = await rows(`
      select has_table_privilege('anon','public.applications','SELECT') as old_access,
        has_function_privilege('anon','public.update_admin_status(text,boolean)','EXECUTE') as old_admin,
        has_function_privilege('anon','public.prrms_claim_notifications(integer,boolean)','EXECUTE') as server_worker,
        has_function_privilege('anon','public.register_admin_account(text,text,text,text,text)','EXECUTE') as registration
    `);
    assert.deepEqual(effective, { old_access: false, old_admin: false, server_worker: false, registration: true });
  });

  it('新增申請、明細、庫存和通知一併寫入，庫存不足時一併回復', async () => {
    await db.exec('set role anon');
    await rows(submit, fixture);
    const insufficient = ['QA-NOT-AVAILABLE', ...fixture.slice(1, 9), [4], [18.5]];
    await assert.rejects(rows(submit, insufficient), /庫存不足/);
    await db.exec('reset role');
    const [inventory] = await rows("select inventory from items_list where item_id = 'QA-ITEM'");
    assert.equal(inventory.inventory, 3);
    const jobs = await rows('select task_id, kind, payload from prrms_private.notification_queue where not canary');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].payload.total_amount, 37);
    assert.equal(jobs[0].payload.items[0].item_name, '測試袋');
    const status = await rows("select * from prrms_list_application_status() where task_id = 'QA-ORDER-1'");
    assert.equal(status[0].applicant_email, undefined);
    assert.equal(status[0].application_items[0].quantity, 2);
  });

  it('以既有帳號登入，保留備註、歷史資料、寄件順序及去重', async () => {
    await db.exec('set role anon');
    const [{ session }] = await rows("select prrms_begin_admin_session('qa-manager',$1)->>'session' as session", [password]);
    assert.match(session, /^[a-f0-9]{64}$/);
    adminSession = session;
    const [{ result: order }] = await rows('select prrms_admin_list_orders($1) as result', [session]);
    assert.equal(order.applicant_email, 'qa@example.com');
    const ready = [session, 'QA-ORDER-1', 'READY', '請領取 & 謝謝', '10000000-0000-4000-8000-000000000001'];
    await rows(update, ready);
    await rows(update, ready);
    await rows(update, [session, 'QA-ORDER-1', 'EXCEPTION', '合成異常原因', '10000000-0000-4000-8000-000000000002']);
    await rows(update, ready);
    await db.exec('reset role');
    const sent = [];
    const send = async mail => {
      sent.push(mail);
      return 'synthetic-message-' + sent.length;
    };
    for (let i = 0; i < 3; i++) assert.equal((await processNotifications(workerClient, config, send)).sent, 1);
    assert.deepEqual(sent.map(mail => mail.to), [config.adminRecipients, ['qa@example.com'], ['qa@example.com']]);
    assert.match(sent[1].html, /請領取 &amp; 謝謝/);
    assert.match(sent[2].html, /合成異常原因/);
    const logged = await rows('select kind, state, payload from prrms_private.notification_queue where not canary order by id');
    assert.deepEqual(logged.map(job => job.kind), ['submitted', 'ready', 'exception']);
    assert.ok(logged.every(job => job.state === 'sent' && job.payload === null));
  });

  it('保留商品、庫存、結案、刪除回補及管理帳號的操作', async () => {
    const session = adminSession;
    await db.exec('set role anon');
    await rows("select prrms_admin_update_inventory($1,'QA-ITEM',4)", [session]);
    await rows("select prrms_admin_set_product_active($1,'QA-ITEM',false)", [session]);
    await rows("select prrms_admin_save_product($1,'QA-ITEM','更新品名',18.5,4,'https://example.com/test.png')", [session]);
    const [product] = await rows("select inventory,is_active,image from items_list where item_id = 'QA-ITEM'");
    assert.deepEqual(product, { inventory: 4, is_active: false, image: 'https://example.com/test.png' });
    await rows("select register_admin_account('qa-pending',$1,'測試管理員','TEST','test@example.com')", [password]);
    const [{ login: pending }] = await rows("select prrms_begin_admin_session('qa-pending',$1) as login", [password]);
    assert.equal(pending.code, 2);
    await rows("select prrms_admin_set_account_active($1,'qa-pending',true)", [session]);
    const [{ login: activated }] = await rows("select prrms_begin_admin_session('qa-pending',$1) as login", [password]);
    assert.equal(activated.code, 1);
    assert.ok((await rows('select * from prrms_admin_list_accounts($1)', [session])).some(account => account.username === 'qa-pending'));
    await rows("select prrms_admin_set_account_active($1,'qa-pending',false)", [session]);
    const [{ remaining }] = await rows("select count(*)::int as remaining from prrms_list_application_status() where task_id = 'QA-ORDER-1'");
    assert.equal(remaining, 1);
    await rows(update, [session, 'QA-ORDER-1', 'END', '', '10000000-0000-4000-8000-000000000003']);
    const [closed] = await rows("select status from prrms_list_application_status() where task_id = 'QA-ORDER-1'");
    assert.equal(closed.status, 'END');
    await rows(update, [session, 'QA-ORDER-1', 'DELETE', '', '10000000-0000-4000-8000-000000000004']);
    const [returned] = await rows("select inventory from items_list where item_id = 'QA-ITEM'");
    assert.equal(returned.inventory, 6);
    const logs = await rows('select prrms_admin_list_inventory_logs($1) as log', [session]);
    assert.ok(logs.some(({ log }) => log.reference_id === 'QA-ORDER-1' && log.operator === 'qa-manager'));
    await rows('select prrms_end_admin_session($1)', [session]);
    await assert.rejects(rows('select prrms_check_admin_session($1)', [session]), /請重新登入/);
    await db.exec('reset role');
  });
});
