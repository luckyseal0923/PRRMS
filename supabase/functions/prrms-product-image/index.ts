import { createServiceClient } from '../_shared/prrms-service.ts';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers });
  const body = await request.json().catch(() => null);
  if (!body || typeof body.session !== 'string' || !/^[a-f0-9]{64}$/.test(body.session)) {
    return Response.json({ error: '請重新登入管理系統' }, { status: 401, headers });
  }

  try {
    const db = createServiceClient();
    const { data: username, error: sessionError } = await db.rpc('prrms_check_admin_session', { p_session: body.session });
    if (sessionError && sessionError.code !== 'PT401') throw sessionError;
    if (!username) return Response.json({ error: '請重新登入管理系統' }, { status: 401, headers });

    const extension = typeof body.extension === 'string' && /^[a-z0-9]{1,12}$/.test(body.extension) ? body.extension : 'img';
    const path = 'products/' + crypto.randomUUID() + '.' + extension;
    const { data, error } = await db.storage.from('product-images').createSignedUploadUrl(path);
    if (error) throw error;
    return Response.json({ path, token: data.token }, { headers });
  } catch {
    console.error('PRRMS could not sign a product image upload');
    return Response.json({ error: '無法取得商品圖片上傳網址' }, { status: 500, headers });
  }
});
