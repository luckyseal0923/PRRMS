-- 先在 Supabase Vault 設定 prrms_notification_url 與 prrms_notification_key。
-- Vault 的 key 需與 Edge Function 專用的 PRRMS_WORKER_KEY 相同。
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if (select count(*) from vault.decrypted_secrets
      where name in ('prrms_notification_url', 'prrms_notification_key')
        and length(decrypted_secret) > 0) <> 2 then
    raise exception '缺少 PRRMS 通知排程的 Vault 設定';
  end if;
end $$;

select cron.schedule('prrms-gmail-notifications', '* * * * *', $job$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'prrms_notification_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-prrms-worker-key', (select decrypted_secret from vault.decrypted_secrets where name = 'prrms_notification_key')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  where exists (
    select 1 from prrms_private.notification_queue
    where (state = 'pending' and next_attempt_at <= now() or state = 'sending')
      and (canary or (select send_application_events from prrms_private.notification_settings where singleton))
  )
  or exists (
    select 1 from prrms_private.notification_queue
    where state in ('failed', 'uncertain') and payload is not null and finished_at < now() - interval '30 days'
  );
$job$);
