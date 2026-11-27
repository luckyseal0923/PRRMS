-- 通知佇列：本檔只建立內部基礎設施，不會啟動或切換正式通知。
-- 不儲存 Gmail 金鑰；通知內容為事件發生當下的快照。
create schema if not exists prrms_private;
revoke all on schema prrms_private from public, anon, authenticated;

create table if not exists prrms_private.notification_settings (
  singleton boolean primary key default true check (singleton),
  send_application_events boolean not null default false
);
insert into prrms_private.notification_settings (singleton) values (true) on conflict do nothing;
alter table prrms_private.notification_settings enable row level security;

create table if not exists prrms_private.notification_queue (
  id bigint generated always as identity primary key,
  task_id text not null,
  kind text not null check (kind in ('submitted', 'ready', 'exception')),
  payload jsonb,
  canary boolean not null default false,
  request_id uuid unique,
  state text not null default 'pending' check (state in ('pending', 'sending', 'sent', 'failed', 'uncertain')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  message_id text,
  error text
);
create index if not exists prrms_pending_notifications on prrms_private.notification_queue (next_attempt_at, id)
  where state = 'pending';
create index if not exists prrms_active_notifications_by_task on prrms_private.notification_queue (task_id, id)
  where state in ('pending', 'sending');
alter table prrms_private.notification_queue enable row level security;
revoke all on all tables in schema prrms_private from public, anon, authenticated;
revoke all on all sequences in schema prrms_private from public, anon, authenticated;

-- 僅供受保護的後端工作程序呼叫；SKIP LOCKED 防止並行重複領取。
create or replace function public.prrms_claim_notifications(p_limit integer default 5, p_canary_only boolean default false)
returns table(id bigint, kind text, payload jsonb, canary boolean)
language plpgsql security definer set search_path = pg_catalog, prrms_private as $$
begin
  return query
  with candidates as (
    select q.id from prrms_private.notification_queue q
    where q.state = 'pending' and q.next_attempt_at <= now()
      and (not p_canary_only or q.canary)
      and (q.canary or exists (
        select 1 from prrms_private.notification_settings where singleton and send_application_events
      ))
      and not exists (
        select 1 from prrms_private.notification_queue previous
        where previous.task_id = q.task_id and previous.id < q.id
          and previous.state in ('pending', 'sending')
      )
    order by q.id
    for update skip locked
    limit least(greatest(coalesce(p_limit, 5), 1), 5)
  )
  update prrms_private.notification_queue q
  set state = 'sending', started_at = now(), attempts = q.attempts + 1
  from candidates c where q.id = c.id
  returning q.id, q.kind, q.payload, q.canary;
end;
$$;

create or replace function public.prrms_finish_notification(p_id bigint, p_state text, p_message_id text default null, p_error text default null)
returns boolean
language plpgsql security definer set search_path = pg_catalog, prrms_private as $$
declare affected integer;
begin
  if p_state is null or p_state not in ('sent', 'failed', 'uncertain', 'retry') then
    raise exception 'invalid notification state';
  end if;
  update prrms_private.notification_queue
  set state = case when p_state = 'retry' and attempts < 5 then 'pending'
                   when p_state = 'retry' then 'failed' else p_state end,
      next_attempt_at = now() + make_interval(mins => attempts * attempts),
      finished_at = case when p_state = 'retry' and attempts < 5 then null else now() end,
      message_id = left(p_message_id, 255),
      error = left(p_error, 500),
      payload = case when p_state = 'sent' then null else payload end
  where id = p_id and state = 'sending';
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

-- 中斷後的 sending 可能已送達，標為 uncertain 供人工核對，避免自動重寄。
create or replace function public.prrms_mark_stale_notifications()
returns integer
language plpgsql security definer set search_path = pg_catalog, prrms_private as $$
declare affected integer;
begin
  update prrms_private.notification_queue set state = 'uncertain', finished_at = now(), error = '寄送結果不明，請先確認 Gmail 寄件紀錄'
  where state = 'sending' and started_at < now() - interval '10 minutes';
  get diagnostics affected = row_count;
  -- 異常通知暫留內容供排查，超過 30 天只保留寄送紀錄。
  update prrms_private.notification_queue set payload = null
  where finished_at < now() - interval '30 days' and payload is not null
    and state in ('failed', 'uncertain');
  return affected;
end;
$$;

revoke all on function public.prrms_claim_notifications(integer, boolean) from public, anon, authenticated;
revoke all on function public.prrms_finish_notification(bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.prrms_mark_stale_notifications() from public, anon, authenticated;
grant execute on function public.prrms_claim_notifications(integer, boolean) to service_role;
grant execute on function public.prrms_finish_notification(bigint, text, text, text) to service_role;
grant execute on function public.prrms_mark_stale_notifications() to service_role;
