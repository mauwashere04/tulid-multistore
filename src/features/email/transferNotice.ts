import { getEmailProvider } from './index';
import type { StoreSettings } from '../settings/db';
import type { TransferAccount } from '../payments/transfer';

function html(text: string): string {
  return text.split('\n').map((line) => `<p>${line.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch] ?? ch)}</p>`).join('');
}

async function send(settings: StoreSettings | undefined, to: string, subject: string, text: string, key: string): Promise<void> {
  const provider = await getEmailProvider(settings);
  if (!provider || !to) {
    console.log(subject, text);
    return;
  }
  await provider.send({ to, subject, text, html: html(text), idempotencyKey: key });
}

/** Customer email: where to pay, and the link to upload proof later. */
export async function deliverTransferCustomer(input: {
  settings?: StoreSettings;
  to: string;
  orderNumber: string;
  total: string;
  instructions: string;
  accounts: TransferAccount[];
  uploadUrl: string;
}): Promise<void> {
  const accounts = input.accounts.map((account) =>
    [account.bank, account.name, account.number, account.qr ? `QR: ${account.qr}` : ''].filter(Boolean).join(' · '),
  );
  const text = [
    `Order ${input.orderNumber}`,
    `Total ${input.total}`,
    input.instructions || 'Send a bank transfer or e-wallet payment, then upload your proof.',
    ...accounts,
    `Upload proof or add a reference: ${input.uploadUrl}`,
  ].filter(Boolean).join('\n');
  await send(input.settings, input.to, `Order ${input.orderNumber}: pay by transfer`, text, `transfer-customer/${input.orderNumber}`);
}

/** One store notice once a reference or proof arrives. */
export async function deliverTransferStore(input: {
  settings?: StoreSettings;
  to: string;
  orderNumber: string;
  total: string;
  email: string;
  reference: string;
  proofUrl: string;
}): Promise<void> {
  const text = [
    `Bank transfer to review: ${input.orderNumber}`,
    `Total ${input.total}`,
    `Customer ${input.email}`,
    input.reference ? `Reference ${input.reference}` : 'No reference yet',
    input.proofUrl ? `Proof ${input.proofUrl}` : 'No proof file yet',
  ].join('\n');
  await send(input.settings, input.to, `Transfer to review ${input.orderNumber}`, text, `transfer-store/${input.orderNumber}/${input.reference}/${input.proofUrl}`);
}
