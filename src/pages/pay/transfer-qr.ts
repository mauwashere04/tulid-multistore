import type { APIRoute } from 'astro';
import { getStoreSettings } from '../../features/settings/db';
import { tenantDb } from '../../features/tenant/context';
import { parseTransferAccounts } from '../../features/payments/transfer';
import { getStorage } from '../../features/storage';

export const prerender = false;

/** GET /pay/transfer-qr?n=account-number — only a QR the store saved on an account. */
export const GET: APIRoute = async ({ url }) => {
  const number = url.searchParams.get('n') ?? '';
  const settings = await getStoreSettings(tenantDb());
  const account = parseTransferAccounts(settings.transferAccounts).find((item) => item.number === number && item.qr && !item.qr.startsWith('https://'));
  if (!account) return new Response('Not found', { status: 404 });
  const object = await getStorage().get(account.qr);
  if (!object) return new Response('Not found', { status: 404 });
  return new Response(object.body, {
    headers: { 'content-type': object.contentType, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' },
  });
};
