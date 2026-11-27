-- 正式站唯讀查核，只確認結構與權限。
select
  current_user as database_role,
  to_regnamespace('prrms_private') is not null as notification_schema_exists,
  to_regprocedure('public.create_promo_application(text,text,text,text,text,text,text,numeric,text[],text[],numeric[],integer[])') is not null as existing_submit_rpc,
  to_regprocedure('public.delete_application_by_admin(text,text)') is not null as existing_delete_rpc,
  to_regprocedure('public.update_inventory_manual(text,integer,text)') is not null as existing_stock_rpc,
  to_regprocedure('public.update_product_active_status(text,boolean,text)') is not null as existing_listing_rpc,
  to_regprocedure('public.get_inventory_logs()') is not null as existing_log_rpc,
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto') as pgcrypto_schema,
  (select public from storage.buckets where id = 'product-images') as existing_product_images_public,
  (select count(*) from public.admin_accounts where is_active) as active_admin_count;
