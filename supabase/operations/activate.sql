-- 正式切換。先確認新版網站已部署且 Gmail 的三種測試信均收得到。
-- 僅調整本系統既有資料表／函數的存取權限，不重建正式資料表。
begin;
do $$
begin
  if (select count(distinct kind) from prrms_private.notification_queue
      where canary and state = 'sent' and finished_at >= now() - interval '24 hours') <> 3 then
    raise exception '需先驗證三種 Gmail 測試通知';
  end if;
end $$;

revoke all on table public.applications, public.application_items, public.items_list,
  public.admin_accounts, public.inventory_logs from public, anon, authenticated;
grant select on public.items_list to anon, authenticated;

revoke execute on function
  public.create_promo_application(text, text, text, text, text, text, text, text, numeric, text[], text[], numeric[], integer[]),
  public.decrease_inventory(text[], integer[]), public.verify_admin_login(text, text),
  public.update_inventory_manual(text, integer, text), public.update_product_active_status(text, boolean, text),
  public.delete_application_by_admin(text, text), public.get_admin_accounts(), public.update_admin_status(text, boolean),
  public.delete_admin_account(text), public.get_inventory_logs()
from public, anon, authenticated;

-- 公開讀取仍存留。上傳由伺服器簽發單一檔案的網址，其他桶的政策也照常有效。
create policy "PRRMS image insert requires server" on storage.objects as restrictive
for insert to anon, authenticated with check (bucket_id <> 'product-images');
create policy "PRRMS image update requires server" on storage.objects as restrictive
for update to anon, authenticated using (bucket_id <> 'product-images') with check (bucket_id <> 'product-images');
create policy "PRRMS image delete requires server" on storage.objects as restrictive
for delete to anon, authenticated using (bucket_id <> 'product-images');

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
