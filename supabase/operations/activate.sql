-- 新版網站通過正式站檢查後，關閉舊版使用的未受保護介面。
-- 僅調整本系統既有資料表／函數的存取權限，不重建正式資料表。
begin;
do $$
begin
  if not exists (select 1 from prrms_private.notification_settings where singleton and send_application_events)
     or not has_function_privilege('anon', 'public.prrms_list_application_status()', 'EXECUTE') then
    raise exception '需先啟用新版介面並確認正式站可用';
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

notify pgrst, 'reload schema';
commit;
