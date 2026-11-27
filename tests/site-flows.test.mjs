import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';

const require = createRequire(process.env.PRRMS_TEST_DEPS || import.meta.url);
const { JSDOM, ResourceLoader, VirtualConsole } = require('jsdom');
const helper = await readFile(new URL('../prrms-html.js', import.meta.url));
const items = [{ item_id: "QA-'1", item_name: '測試袋 & 卡片', inventory: 5, price: 18.5, image: null, is_active: true }];
const order = {
  task_id: "QA-'ORDER", applicant_name: '合成甲 & 乙', staff_id: 'QA-STAFF', department: '測試處',
  created_at: '2026-11-27T00:00:00Z', status: 'SUBMITTED', total_amount: 18.5,
  applicant_email: 'test@example.com', applicant_phone: '0000', cost_center: 'T', reason: '測試用',
  application_items: [{ item_id: items[0].item_id, item_name: items[0].item_name, quantity: 1, unit_price: 18.5, subtotal: 18.5 }],
};

class OfflineAssets extends ResourceLoader {
  fetch(url) {
    return url.endsWith('/prrms-html.js') ? Promise.resolve(helper) : Promise.resolve(Buffer.from(''));
  }
}
const success = data => ({ data, error: null });
const eventually = async predicate => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await setTimeout(10);
  }
  assert.ok(predicate(), '頁面沒有到達預期狀態');
};

async function openPage(file, handlers) {
  const calls = [];
  const alerts = [];
  const frontendErrors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => frontendErrors.push(error));
  const site = new JSDOM(await readFile(new URL('../' + file, import.meta.url), 'utf8'), {
    url: 'https://prrms-test.example/' + file,
    runScripts: 'dangerously',
    resources: new OfflineAssets(),
    virtualConsole: console,
    beforeParse(window) {
      window.alert = text => alerts.push(text);
      window.confirm = () => true;
      window.fetch = () => { throw new Error('測試頁面不應呼叫外部網路'); };
      window.supabase = {
        createClient() {
          const select = {
            select: () => select,
            eq: () => select,
            ilike: () => select,
            order: async () => success(items),
          };
          return {
            from(name) {
              assert.equal(name, 'items_list');
              return select;
            },
            async rpc(name, params) {
              calls.push({ name, params });
              assert.ok(handlers[name], '未預期的網站操作 ' + name);
              return success(handlers[name](params));
            },
            functions: {
              async invoke(name, request) {
                calls.push({ name, params: request.body });
                return success({ path: 'products/qa.png', token: 'test-signed-token' });
              },
            },
            storage: {
              from(bucket) {
                assert.equal(bucket, 'product-images');
                return {
                  async uploadToSignedUrl(path, token, file) {
                    calls.push({ name: 'upload', params: { path, token, size: file.size } });
                    return success({ path });
                  },
                  getPublicUrl: path => ({ data: { publicUrl: 'https://example.com/' + path } }),
                };
              },
            },
          };
        },
      };
    },
  });
  if (site.window.document.readyState !== 'complete') {
    await new Promise(resolve => site.window.addEventListener('load', resolve, { once: true }));
  }
  return { site, document: site.window.document, calls, alerts, frontendErrors };
}

test('前台保留商品、數量、總額、送出申請及進度查詢', async (t) => {
  const page = await openPage('index.html', { prrms_submit_application: () => null });
  t.after(() => page.site.window.close());
  await eventually(() => page.document.querySelector('.qty-btn.plus'));
  page.document.querySelector('.qty-btn.plus').click();
  assert.equal(page.document.querySelector('.qty-input').value, '1');
  const form = page.document.getElementById('applyForm');
  for (const [field, value] of Object.entries({
    applicant_name: order.applicant_name, staff_id: order.staff_id, phone: order.applicant_phone,
    applicant_email: order.applicant_email, department: order.department, costCenter: order.cost_center, reason: order.reason,
  })) form.elements.namedItem(field).value = value;
  form.dispatchEvent(new page.site.window.Event('submit', { cancelable: true }));
  await eventually(() => page.alerts.some(text => text.includes('申請成功')));
  assert.equal(page.calls[0].name, 'prrms_submit_application');
  assert.deepEqual(Array.from(page.calls[0].params.p_item_ids), [items[0].item_id]);
  assert.deepEqual(Array.from(page.calls[0].params.p_seen_prices), [18.5]);
  assert.deepEqual(page.frontendErrors, []);

  const status = await openPage('Items-status.html', { prrms_list_application_status: () => [order] });
  t.after(() => status.site.window.close());
  await eventually(() => status.document.querySelector('.toggle-btn'));
  assert.match(status.document.getElementById('activeBoard').textContent, /合成甲 & 乙/);
  status.document.querySelector('.toggle-btn').click();
  assert.match(status.document.querySelector('.details.open').textContent, /測試袋 & 卡片/);
  assert.deepEqual(status.frontendErrors, []);
});

test('後台保留登入、訂單明細、狀態與備註、商品圖片及管理頁籤', async (t) => {
  const page = await openPage('admin.html', {
    prrms_begin_admin_session: () => ({ code: 1, session: 'a'.repeat(64), username: 'qa-user' }),
    prrms_admin_list_orders: () => [order],
    prrms_admin_update_order: () => null,
    prrms_admin_save_product: () => null,
    prrms_admin_list_accounts: () => [{ username: 'qa-user', full_name: '測試管理員' }],
    prrms_admin_list_inventory_logs: () => [],
  });
  t.after(() => page.site.window.close());
  const { document, site, calls, alerts, frontendErrors } = page;
  assert.equal(document.getElementById('loginView').classList.contains('hidden'), false);
  document.getElementById('loginUser').value = 'qa-user';
  document.getElementById('loginPass').value = 'test-password';
  document.querySelector('button[onclick^="handleLogin"]').click();
  await eventually(() => document.querySelector('#orderTable button'));
  document.querySelector('#orderTable button').click();
  assert.match(document.getElementById('orderDetail').textContent, /test@example.com/);
  site.window.closeModal();
  document.querySelector('#orderTable .btn-primary').click();
  await eventually(() => document.getElementById('newStatus'));
  await setTimeout(0);
  document.getElementById('newStatus').value = 'EXCEPTION';
  document.getElementById('newStatus').dispatchEvent(new site.window.Event('change'));
  assert.equal(document.getElementById('reasonField').style.display, 'block');
  document.getElementById('statusNote').value = '合成異常原因';
  document.querySelector('#orderDetail .btn-success').click();
  await eventually(() => alerts.some(text => text.includes('更新成功')));
  const change = calls.find(({ name }) => name === 'prrms_admin_update_order').params;
  assert.equal(change.p_status, 'EXCEPTION');
  assert.equal(change.p_comment, '合成異常原因');
  assert.equal(change.p_session, 'a'.repeat(64));

  document.getElementById('nav-listing').click();
  await eventually(() => document.querySelector('button[onclick^="editProd()"]'));
  document.querySelector('button[onclick^="editProd()"]').click();
  document.getElementById('pname').value = '測試商品';
  document.getElementById('pprice').value = '18.5';
  site.window.selectedImageFile = new site.window.File(['png'], 'qa.png', { type: 'image/png' });
  document.querySelector('button[onclick^="saveProd"]').click();
  await eventually(() => alerts.some(text => text.includes('商品資料與圖片已儲存')));
  assert.equal(calls.find(({ name }) => name === 'upload').params.token, 'test-signed-token');
  assert.equal(calls.find(({ name }) => name === 'prrms_admin_save_product').params.p_image, 'https://example.com/products/qa.png');

  document.getElementById('nav-accounts').click();
  await eventually(() => document.getElementById('accountsTable').textContent.includes('測試管理員'));
  document.getElementById('nav-logs').click();
  await eventually(() => calls.some(({ name }) => name === 'prrms_admin_list_inventory_logs'));
  assert.deepEqual(frontendErrors, []);
});
