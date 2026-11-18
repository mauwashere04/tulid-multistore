import type { EmailProvider, EmailMessage } from './provider';

/**
 * Brevo (transactional API) adapter: one HTTPS call, so it runs on the Workers free plan with no binding.
 *
 * This is the PLATFORM's email account, shared by every store that has not configured a provider of its own. Brevo's
 * free tier sends without a verified domain, which is why it is the launch default: the sender is the one address
 * verified on the platform's Brevo account (BREVO_SENDER_EMAIL), the display name says which store the mail is from,
 * and Reply-To is the store's own address so a customer's reply reaches the owner.
 *
 * The API key is the Worker secret BREVO_API_KEY. The free tier allows 300 sends a day for the whole account; the
 * cap Storepier enforces below that is in dailyCap.ts, and what happens to a send over the cap is in queue.ts.
 */
export const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

export interface BrevoSender {
  /** The address verified on the Brevo account. */
  email: string;
  /** Display name, e.g. "Acme Mugs via Storepier". */
  name: string;
  /** Where replies go: the store's own address. */
  replyTo?: string | null;
}

export function createBrevoEmail(apiKey: string, sender: BrevoSender): EmailProvider {
  return {
    async send(msg: EmailMessage): Promise<void> {
      const res = await fetch(BREVO_ENDPOINT, {
        method: 'POST',
        headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: sender.email, name: sender.name },
          to: [{ email: msg.to }],
          subject: msg.subject,
          htmlContent: msg.html,
          textContent: msg.text,
          ...(sender.replyTo ? { replyTo: { email: sender.replyTo } } : {}),
        }),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        throw new Error(`Brevo send failed (${res.status}): ${detail.slice(0, 300)}`);
      }
    },
  };
}
