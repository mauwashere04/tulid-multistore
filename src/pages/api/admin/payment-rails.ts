import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { can } from '../../../features/auth/roles';
import { setSetting } from '../../../features/settings/db';
import { TEST_PAYMENT_RAILS } from '../../../features/payments/testRails';
import { liveKeyError } from '../../../features/payments/paymongo';
import { accountsJson, QR_MAX_BYTES, QR_TYPES, type TransferAccount } from '../../../features/payments/transfer';
import { getStorage } from '../../../features/storage';

export const prerender = false;

/** Which test-mode rails this store offers. The secret is stored and never sent back. */
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  if (!locals.admin || !can(locals.admin.role, 'settings')) return new Response('Forbidden.', { status: 403 });
  const form = await request.formData();
  const rails = TEST_PAYMENT_RAILS.filter((rail) => form.get(rail) === 'on');
  await setSetting(tenantDb(), 'enabled_payment_rails', rails.join(','));
  await setSetting(tenantDb(), 'payment_test_mode', form.get('payment_test_mode') === 'on' ? '1' : null);
  const secret = String(form.get('test_payment_secret') ?? '').trim();
  if (secret) {
    if (liveKeyError(secret)) return redirect('/admin/payments?error=live-key', 303);
    if (secret.length < 8 || secret.length > 200) return redirect('/admin/payments?error=secret', 303);
    await setSetting(tenantDb(), 'test_payment_secret', secret);
  }
  await setSetting(tenantDb(), 'cod_enabled', form.get('cod_enabled') === 'on' ? '1' : null);
  const fee = Number(String(form.get('cod_fee') ?? form.get('cod_fee_php') ?? '').trim());
  await setSetting(tenantDb(), 'cod_fee_cents', Number.isFinite(fee) && fee > 0 ? String(Math.round(fee * 100)) : '0');
  const instructions = String(form.get('cod_instructions') ?? '').trim().slice(0, 300);
  await setSetting(tenantDb(), 'cod_instructions', instructions || null);
  await setSetting(tenantDb(), 'transfer_enabled', form.get('transfer_enabled') === 'on' ? '1' : null);
  const transferInstructions = String(form.get('transfer_instructions') ?? '').trim().slice(0, 300);
  await setSetting(tenantDb(), 'transfer_instructions', transferInstructions || null);
  const banks = form.getAll('transfer_bank').map((value) => String(value));
  const names = form.getAll('transfer_name').map((value) => String(value));
  const numbers = form.getAll('transfer_number').map((value) => String(value));
  const existing = form.getAll('transfer_qr_existing').map((value) => String(value));
  const files = form.getAll('transfer_qr_file');
  const accounts: TransferAccount[] = [];
  for (let i = 0; i < banks.length; i++) {
    const bank = banks[i].trim().slice(0, 60);
    const number = (numbers[i] ?? '').trim().slice(0, 40);
    if (!bank || !number) continue;
    let qr = (existing[i] ?? '').trim().slice(0, 300);
    const file = files[i];
    if (file instanceof File && file.size > 0) {
      if (!QR_TYPES.has(file.type) || file.size > QR_MAX_BYTES) return redirect('/admin/payments?error=qr', 303);
      qr = `transfer-qr/${i}-${Date.now()}`;
      await getStorage().put(qr, await file.arrayBuffer(), file.type, { cacheControl: 'private, no-store' });
    }
    accounts.push({ bank, name: (names[i] ?? '').trim().slice(0, 80), number, qr });
  }
  await setSetting(tenantDb(), 'transfer_accounts', accounts.length ? accountsJson(accounts) : null);
  return redirect('/admin/payments?notice=saved', 303);
};
