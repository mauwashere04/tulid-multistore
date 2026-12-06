/**
 * The owner-invitation email. The platform provider sends it. A missing provider, or a send that throws,
 * never hides the one-time link: the operator can still copy it.
 */
import type { EmailMessage, EmailProvider } from '../email/provider.ts';

export type InviteMailResult = 'sent' | 'skipped' | 'failed';

export function buildInviteMail(input: { to: string; url: string; storeName: string }): EmailMessage {
  const store = input.storeName.trim() || 'your store';
  const text = [
    `You are invited to own ${store}.`,
    '',
    'Open this link to set your password. It works once.',
    input.url,
    '',
    'If you were not expecting this, you can ignore it.',
  ].join('\n');
  const html = `<p>You are invited to own ${escapeHtml(store)}.</p><p><a href="${escapeHtml(input.url)}">Set your password</a></p><p>The link works once. If you were not expecting this, you can ignore it.</p>`;
  return {
    to: input.to,
    subject: `You are invited to own ${store}`,
    html,
    text,
    category: 'auth',
  };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Send the invitation. `skipped` means there is no platform provider. `failed` means the send threw. */
export async function deliverOwnerInvite(
  provider: EmailProvider | null,
  input: { to: string; url: string; storeName: string },
): Promise<InviteMailResult> {
  if (!provider) return 'skipped';
  try {
    await provider.send(buildInviteMail(input));
    return 'sent';
  } catch (err) {
    const message = err instanceof Error ? err.message : 'send failed';
    console.error(JSON.stringify({ event: 'invite_undeliverable', message }));
    return 'failed';
  }
}

export function inviteFlashCopy(result: InviteMailResult | undefined, email: string): string {
  if (result === 'sent') return `Invitation email sent to ${email}. The link is below if they need it again.`;
  return 'The link could not be emailed. Send it to the owner yourself.';
}
