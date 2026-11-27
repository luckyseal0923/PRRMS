-- 只建立三筆合成通知。寄件程式強制把測試信寄到 PRRMS_CANARY_RECIPIENT。
-- 設定並確認該信箱後執行。此檔不修改申請、商品或庫存。
with run as (
  select left(replace(gen_random_uuid()::text, '-', ''), 12) as code
), jobs(kind, sequence) as (
  values ('submitted', 1), ('ready', 2), ('exception', 3)
)
insert into prrms_private.notification_queue (task_id, kind, canary, payload)
select ref.task_id, jobs.kind, true, jsonb_build_object(
  'task_id', ref.task_id, 'applicant_name', '合成測試申請人', 'staff_id', 'TEST',
  'applicant_phone', '0000', 'applicant_email', 'test@example.invalid',
  'department', '測試單位', 'cost_center', 'TEST', 'reason', '驗證 Gmail 通知格式',
  'total_amount', 36, 'review_comment', '測試備註，無需處理',
  'items', jsonb_build_array(jsonb_build_object(
    'item_name', '測試公關品', 'quantity', 2, 'unit_price', 18, 'subtotal', 36
  ))
)
from run cross join jobs
cross join lateral (select concat('PRRMS-TEST-', run.code, '-', jobs.sequence) as task_id) ref
returning task_id, kind, state;
