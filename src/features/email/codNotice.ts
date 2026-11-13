import { getEmailProvider } from './index';
import type { StoreSettings } from '../settings/db';

/** Customer confirmation for a cash-on-delivery order. Logged when no mail provider is configured. */
export async function deliverCodInstructions(input: {
  settings?: StoreSettings;
  to: string;
  orderNumber: string;
  total: string;
  instructions: string;
  contact: string;
}): Promise<string> {
  const text = [
    `Order ${input.orderNumber}`,
    `Total ${input.total}`,
    input.instructions,
    input.contact ? `Questions: ${input.contact}` : '',
  ].filter(Boolean).join('\n');
  const provider = await getEmailProvider(input.settings);
  if (!provider || !input.to) {
    console.log(text);
    return text;
  }
  await provider.send({
    to: input.to,
    subject: `Order ${input.orderNumber}`,
    text,
    html: text.split('\n').map((line) => `<p>${line.replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[ch] ?? ch)}</p>`).join(''),
    idempotencyKey: `cod-instructions/${input.orderNumber}`,
  });
  return text;
}
