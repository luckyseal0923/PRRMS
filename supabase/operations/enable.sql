-- 三種試寄均實收後，先開放新版介面，再發佈新版網頁。
-- 舊版仍走原路徑。只有呼叫新版介面才會排入 Gmail 通知。
begin;
do $$
begin
  if (select count(distinct kind) from prrms_private.notification_queue
      where canary and state = 'sent' and finished_at >= now() - interval '24 hours') <> 3 then
    raise exception '需先驗證三種 Gmail 測試通知';
  end if;
end $$;

grant execute on function
  public.prrms_begin_admin_session(text, text), public.prrms_check_admin_session(text), public.prrms_end_admin_session(text),
  public.prrms_submit_application(text, text, text, text, text, text, text, text, text[], integer[], numeric[]),
  public.prrms_admin_update_order(text, text, text, text, uuid), public.prrms_list_application_status(),
  public.prrms_admin_list_orders(text), public.prrms_admin_update_inventory(text, text, integer),
  public.prrms_admin_set_product_active(text, text, boolean),
  public.prrms_admin_save_product(text, text, text, numeric, integer, text), public.prrms_admin_list_accounts(text),
  public.prrms_admin_set_account_active(text, text, boolean), public.prrms_admin_delete_account(text, text),
  public.prrms_admin_list_inventory_logs(text)
to anon, authenticated;

update prrms_private.notification_settings set send_application_events = true where singleton;
notify pgrst, 'reload schema';
commit;
