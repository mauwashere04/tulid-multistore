import type { EmailMessage } from './provider';
import { PALETTE, emailShell, emailButton } from './layout';
import { resolveWording, wordingHtml, type EmailWording } from './wording';

/** How long a sign-in link works, as the email says it (customer.ts MAGIC_TTL is 15 minutes). */
const EXPIRES_IN = '15 minutes';

/**
 * Passwordless sign-in email — a single-use, short-lived magic link. `wording` is the store's own text for it
 * (Admin → Emails); a part it leaves empty keeps the built-in text.
 */
export function loginLinkEmail(to: string, link: string, storeName: string, wording?: EmailWording | null): EmailMessage {
  const w = resolveWording(wording, 'customer_sign_in', { store_name: storeName, customer_email: to, expires_in: EXPIRES_IN });
  const subject = w.subject ?? `Sign in to ${storeName}`;
  const text = [
    w.heading ?? `Click to sign in to ${storeName}:`,
    ...(w.intro ? [``, w.intro] : []),
    ``,
    link,
    ``,
    w.footerNote ?? `This link expires in 15 minutes. If you didn't request it, ignore this email.`,
  ].join('\n');
  const html = emailShell({
    storeName,
    heading: w.heading ?? 'Sign in',
    subheading: w.intro !== undefined ? wordingHtml(w.intro) : 'This link expires in 15 minutes and can only be used once.',
    body:
      emailButton(link, w.buttonLabel ?? 'Sign in') +
      `<p style="margin:0;font-size:12px;line-height:1.6;color:${PALETTE.muted};">
        Button not working? Paste this into your browser:<br>
        <a href="${link}" style="color:${PALETTE.muted};word-break:break-all;">${link}</a>
      </p>`,
    footer: w.footerNote !== undefined ? wordingHtml(w.footerNote) : "If you didn't request this, you can safely ignore this email.",
  });
  return { to, subject, html, text };
}
