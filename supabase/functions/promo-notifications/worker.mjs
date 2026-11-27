import { buildNotification, GmailDeliveryError, sendViaGmail, validEmail } from './mail.mjs';

async function processJob(db, job, config, send) {
  let state = 'failed';
  let messageId = null;
  let detail = null;
  let startedSend = false;
  try {
    const { payload: order, kind } = job;
    const to = job.canary ? [config.canaryRecipient]
      : kind === 'submitted' ? config.adminRecipients : [order.applicant_email];
    if (!to.length || !to.every(validEmail)) throw new Error('收件地址格式不符');
    const { subject, html } = buildNotification(kind, order);
    startedSend = true;
    messageId = await send({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      refreshToken: config.refreshToken,
      from: config.from,
      to,
      subject: job.canary ? '[驗收測試] ' + subject : subject,
      html,
    });
    state = 'sent';
  } catch (error) {
    if (error instanceof GmailDeliveryError) {
      state = error.state;
      detail = error.message;
    } else if (startedSend) {
      state = 'uncertain';
      detail = '寄送結果不明，請先確認 Gmail 寄件紀錄';
    } else {
      detail = '通知資料或收件地址不完整';
    }
  }
  const { data: finished, error: finishError } = await db.rpc('prrms_finish_notification', {
    p_id: job.id, p_state: state, p_message_id: messageId, p_error: detail,
  });
  if (finishError || finished !== true) throw new Error('無法記錄通知結果，請核對寄件紀錄');
  return state;
}

export async function processNotifications(db, config, send = sendViaGmail) {
  if (!config.clientId || !config.clientSecret || !config.refreshToken || !validEmail(config.from) ||
      !config.adminRecipients?.length || !config.adminRecipients.every(validEmail)) {
    throw new Error('通知設定不完整');
  }
  const { error: staleError } = await db.rpc('prrms_mark_stale_notifications');
  if (staleError) throw new Error('無法檢查通知狀態');
  const { data: jobs, error: claimError } = await db.rpc('prrms_claim_notifications', { p_limit: 5 });
  if (claimError) throw new Error('無法讀取通知佇列');
  const outcomes = await Promise.allSettled((jobs || []).map(job => processJob(db, job, config, send)));
  const result = { sent: 0, failed: 0, uncertain: 0, retry: 0 };
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
    result[outcome.value]++;
  }
  return result;
}
