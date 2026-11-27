-- 新網站使用的 RPC。部署後仍須執行 activate.sql 才會對網站開放。
-- 沿用現有帳號、申請單、商品和庫存資料。
begin;

create table prrms_private.admin_sessions (
  token_hash bytea primary key,
  username text not null references public.admin_accounts (username) on delete cascade,
  expires_at timestamptz not null
);
create index prrms_admin_sessions_by_user on prrms_private.admin_sessions (username);

create table prrms_private.admin_login_attempts (
  username_key bytea primary key,
  window_start timestamptz not null,
  attempts integer not null
);

revoke all on prrms_private.admin_sessions, prrms_private.admin_login_attempts from public, anon, authenticated;
alter table prrms_private.admin_sessions enable row level security;
alter table prrms_private.admin_login_attempts enable row level security;

create function prrms_private.require_admin(p_session text)
returns text
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  actor text;
begin
  if p_session is not null and p_session ~ '^[a-f0-9]{64}$' then
    select s.username into actor
    from prrms_private.admin_sessions s
    join public.admin_accounts a on a.username = s.username
    where s.token_hash = sha256(convert_to(p_session, 'UTF8'))
      and s.expires_at > now() and a.is_active;
  end if;
  if actor is null then
    raise exception '請重新登入管理系統' using errcode = 'PT401';
  end if;
  return actor;
end;
$$;

create function public.prrms_begin_admin_session(p_username text, p_password text)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, extensions, public, pg_temp as $$
declare
  account_key bytea;
  attempt_count integer;
  login_result integer;
  session_token text;
begin
  if p_username is null or p_password is null or length(p_username) not between 1 and 254
     or length(p_password) not between 1 and 1024 then
    return jsonb_build_object('code', 0);
  end if;
  account_key := sha256(convert_to(lower(p_username), 'UTF8'));
  insert into prrms_private.admin_login_attempts as attempts (username_key, window_start, attempts)
  values (account_key, now(), 1)
  on conflict (username_key) do update
  set attempts = case when attempts.window_start <= now() - interval '15 minutes' then 1
                      else least(attempts.attempts + 1, 9) end,
      window_start = case when attempts.window_start <= now() - interval '15 minutes' then now()
                          else attempts.window_start end
  returning attempts.attempts into attempt_count;

  if attempt_count > 8 then return jsonb_build_object('code', 3); end if;
  login_result := public.verify_admin_login(p_username, p_password);
  if login_result is distinct from 1 then return jsonb_build_object('code', login_result); end if;

  session_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into prrms_private.admin_sessions (token_hash, username, expires_at)
  values (sha256(convert_to(session_token, 'UTF8')), p_username, now() + interval '12 hours');
  delete from prrms_private.admin_login_attempts where username_key = account_key;
  return jsonb_build_object('code', 1, 'session', session_token, 'username', p_username);
end;
$$;

create function public.prrms_check_admin_session(p_session text)
returns text
language sql security definer set search_path = pg_catalog, pg_temp as $$
  select prrms_private.require_admin(p_session);
$$;

create function public.prrms_end_admin_session(p_session text)
returns void
language sql security definer set search_path = pg_catalog, pg_temp as $$
  delete from prrms_private.admin_sessions
  where p_session ~ '^[a-f0-9]{64}$' and token_hash = sha256(convert_to(p_session, 'UTF8'));
$$;

create function prrms_private.order_items(p_task_id text)
returns jsonb
language sql stable set search_path = pg_catalog, pg_temp as $$
  select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb)
  from public.application_items i where i.task_id = p_task_id;
$$;

create function prrms_private.enqueue_order_mail(p_kind text, p_task_id text, p_request_id uuid default null)
returns void
language sql set search_path = pg_catalog, pg_temp as $$
  insert into prrms_private.notification_queue (task_id, kind, request_id, payload)
  select a.task_id, p_kind, p_request_id,
    jsonb_build_object('task_id', a.task_id, 'applicant_name', a.applicant_name,
      'applicant_email', a.applicant_email, 'total_amount', a.total_amount,
      'items', prrms_private.order_items(a.task_id)) ||
    case when p_kind = 'submitted' then jsonb_build_object(
      'staff_id', a.staff_id, 'department', a.department, 'cost_center', a.cost_center,
      'applicant_phone', a.applicant_phone, 'reason', a.reason)
    else jsonb_build_object('review_comment', a.review_comment) end
  from public.applications a where a.task_id = p_task_id;
$$;

create function public.prrms_submit_application(
  p_task_id text, p_applicant_name text, p_staff_id text, p_phone text, p_email text,
  p_department text, p_cost_center text, p_reason text, p_item_ids text[], p_quantities integer[],
  p_seen_prices numeric[]
)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  item_count integer := cardinality(p_item_ids);
  item_names text[];
  prices numeric[];
  total numeric;
begin
  if p_task_id is null or length(p_task_id) not between 1 and 100
     or p_applicant_name is null or length(p_applicant_name) not between 1 and 150
     or p_staff_id is null or length(p_staff_id) not between 1 and 150
     or p_phone is null or length(p_phone) not between 1 and 150
     or p_email is null or length(p_email) > 254
     or p_email !~ '^[A-Za-z0-9!#$%&''*+/=?^_{}|~.-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$'
     or p_department is null or length(p_department) not between 1 and 300
     or p_cost_center is null or length(p_cost_center) not between 1 and 150
     or p_reason is null or length(p_reason) not between 1 and 10000 then
    raise exception '請確認申請資料及電子信箱格式';
  end if;
  if item_count is null or item_count not between 1 and 1000
     or cardinality(p_quantities) is distinct from item_count
     or cardinality(p_seen_prices) is distinct from item_count
     or exists (select 1 from unnest(p_quantities) q where q is null or q <= 0)
     or (select count(distinct id) from unnest(p_item_ids) id) <> item_count then
    raise exception '請確認申請品項及數量';
  end if;

  -- 先固定商品資料及鎖定順序，避免價格或庫存在一筆申請儲存中途變動。
  perform 1 from public.items_list i where i.item_id = any(p_item_ids) order by i.item_id for update;
  select array_agg(i.item_name order by selection.idx),
         array_agg(i.price order by selection.idx),
         sum(i.price * selection.qty)
  into item_names, prices, total
  from unnest(p_item_ids, p_quantities, p_seen_prices) with ordinality selection(id, qty, seen_price, idx)
  join public.items_list i on i.item_id = selection.id
  where i.is_active and i.price = selection.seen_price;
  if cardinality(item_names) is distinct from item_count then
    raise exception '商品已下架或價格有變動，請重新整理後再送出';
  end if;

  perform public.create_promo_application(
    p_task_id, p_applicant_name, p_staff_id, p_phone, p_email, p_department, p_cost_center, p_reason,
    total, p_item_ids, item_names, prices, p_quantities
  );
  perform prrms_private.enqueue_order_mail('submitted', p_task_id);
end;
$$;

create function public.prrms_admin_update_order(
  p_session text, p_task_id text, p_status text, p_comment text, p_request_id uuid
)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  actor text := prrms_private.require_admin(p_session);
begin
  if p_request_id is null or p_status is null
     or p_status not in ('SUBMITTED', 'PREPARING', 'READY', 'EXCEPTION', 'END', 'DELETE') then
    raise exception '無法辨識的申請狀態';
  end if;
  if p_status = 'EXCEPTION' and nullif(btrim(p_comment), '') is null then
    raise exception '請填寫異常原因';
  end if;
  if length(p_comment) > 10000 then raise exception '備註過長'; end if;

  -- 同一張單依序處理。瀏覽器重送同一次寄信請求時，不會重複更新或發信。
  perform 1 from public.applications where task_id = p_task_id for update;
  if not found then raise exception '找不到申請單'; end if;
  if exists (select 1 from prrms_private.notification_queue
             where request_id = p_request_id and task_id = p_task_id) then return; end if;
  if p_status = 'DELETE' then
    perform public.delete_application_by_admin(p_task_id, actor);
    return;
  end if;
  update public.applications
  set status = p_status, review_comment = coalesce(p_comment, ''), updated_at = now()
  where task_id = p_task_id;

  if p_status in ('READY', 'EXCEPTION') then
    perform prrms_private.enqueue_order_mail(lower(p_status), p_task_id, p_request_id);
  end if;
end;
$$;

create function public.prrms_list_application_status()
returns table (
  task_id text, applicant_name text, staff_id text, department text, status text, review_comment text,
  total_amount numeric, created_at timestamptz, updated_at timestamptz, application_items jsonb
)
language sql stable security definer set search_path = pg_catalog, pg_temp as $$
  select a.task_id, a.applicant_name, a.staff_id, a.department, a.status,
    case when upper(a.status) = 'EXCEPTION' then a.review_comment else null end,
    a.total_amount, a.created_at, a.updated_at,
    coalesce((
      select jsonb_agg(jsonb_build_object('item_name', i.item_name, 'quantity', i.quantity) order by i.id)
      from public.application_items i where i.task_id = a.task_id
    ), '[]'::jsonb)
  from public.applications a
  order by a.created_at desc
  limit 1000;
$$;

create function public.prrms_admin_list_orders(p_session text)
returns setof jsonb
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform prrms_private.require_admin(p_session);
  return query
  select to_jsonb(a) || jsonb_build_object('application_items', prrms_private.order_items(a.task_id))
  from public.applications a order by a.created_at desc limit 1000;
end;
$$;

create function public.prrms_admin_update_inventory(p_session text, p_item_id text, p_new_qty integer)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform public.update_inventory_manual(p_item_id, p_new_qty, prrms_private.require_admin(p_session));
end;
$$;

create function public.prrms_admin_set_product_active(p_session text, p_item_id text, p_is_active boolean)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform public.update_product_active_status(p_item_id, p_is_active, prrms_private.require_admin(p_session));
end;
$$;

create function public.prrms_admin_save_product(
  p_session text, p_item_id text, p_name text, p_price numeric, p_inventory integer, p_image text
)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform set_config('my.app.operator', prrms_private.require_admin(p_session), true);
  perform set_config('my.app.reference_id', 'MANUAL_ADJUST', true);
  insert into public.items_list (item_id, item_name, price, inventory, image)
  values (p_item_id, p_name, p_price, p_inventory, p_image)
  on conflict (item_id) do update
  set item_name = excluded.item_name, price = excluded.price, inventory = excluded.inventory, image = excluded.image;
end;
$$;

create function public.prrms_admin_list_accounts(p_session text)
returns table (username text, full_name text, staff_id text, email text, is_active boolean, created_at timestamptz)
language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform prrms_private.require_admin(p_session);
  return query select * from public.get_admin_accounts();
end;
$$;

create function public.prrms_admin_set_account_active(p_session text, p_username text, p_is_active boolean)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if prrms_private.require_admin(p_session) = p_username then raise exception '無法操作目前登入的帳號'; end if;
  perform public.update_admin_status(p_username, p_is_active);
  if not p_is_active then
    delete from prrms_private.admin_sessions where username = p_username;
  end if;
end;
$$;

create function public.prrms_admin_delete_account(p_session text, p_username text)
returns void
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  if prrms_private.require_admin(p_session) = p_username or p_username = 'admin' then
    raise exception '無法刪除此帳號';
  end if;
  perform public.delete_admin_account(p_username);
end;
$$;

create function public.prrms_admin_list_inventory_logs(p_session text)
returns setof jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform prrms_private.require_admin(p_session);
  return query select to_jsonb(l) from public.get_inventory_logs() l limit 1000;
end;
$$;

revoke all on all functions in schema prrms_private from public, anon, authenticated;
revoke all on function
  public.prrms_begin_admin_session(text, text), public.prrms_check_admin_session(text), public.prrms_end_admin_session(text),
  public.prrms_submit_application(text, text, text, text, text, text, text, text, text[], integer[], numeric[]),
  public.prrms_admin_update_order(text, text, text, text, uuid), public.prrms_list_application_status(),
  public.prrms_admin_list_orders(text), public.prrms_admin_update_inventory(text, text, integer),
  public.prrms_admin_set_product_active(text, text, boolean),
  public.prrms_admin_save_product(text, text, text, numeric, integer, text), public.prrms_admin_list_accounts(text),
  public.prrms_admin_set_account_active(text, text, boolean), public.prrms_admin_delete_account(text, text),
  public.prrms_admin_list_inventory_logs(text)
from public, anon, authenticated;
grant execute on function public.prrms_check_admin_session(text) to service_role;

notify pgrst, 'reload schema';
commit;
