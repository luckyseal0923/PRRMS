import { createServiceClient } from '../_shared/prrms-service.ts';
import { processNotifications } from './worker.mjs';

function matchesWorkerKey(sent: string | null) {
  const expected = Deno.env.get('PRRMS_WORKER_KEY');
  if (!expected || !/^[a-f0-9]{64}$/.test(expected) || !sent || sent.length !== expected.length) return false;
  let different = 0;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ sent.charCodeAt(i);
  return different === 0;
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  if (!matchesWorkerKey(request.headers.get('x-prrms-worker-key'))) {
    return new Response(null, { status: 401 });
  }
  try {
    const result = await processNotifications(createServiceClient(), {
      clientId: Deno.env.get('GMAIL_CLIENT_ID'),
      clientSecret: Deno.env.get('GMAIL_CLIENT_SECRET'),
      refreshToken: Deno.env.get('GMAIL_REFRESH_TOKEN'),
      from: Deno.env.get('PRRMS_GMAIL_FROM'),
      canaryRecipient: Deno.env.get('PRRMS_CANARY_RECIPIENT'),
      adminRecipients: (Deno.env.get('PRRMS_ADMIN_RECIPIENTS') || '').split(/[,;]/).map(x => x.trim()).filter(Boolean),
    });
    return Response.json(result);
  } catch (error) {
    // 此處的錯誤是工作程序的狀態，郵件內容與憑證留在各自的儲存區。
    console.error('PRRMS notification worker failed', error instanceof Error ? error.message : 'unknown worker error');
    return Response.json({ error: 'notification worker failed' }, { status: 500 });
  }
});
