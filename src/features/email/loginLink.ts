import type { EmailTheme } from './emailTheme';
import { DEFAULT_EMAIL_THEME } from './emailTheme';
import type { EmailMessage } from './provider';
import { emailShell, emailButton } from './layout';
import { resolveWording, wordingHtml, type EmailWording } from './wording';

/** How long a sign-in code works, as the email says it. */
const EXPIRES_IN = '10 minutes';

/**
 * Customer sign-in email. The link only opens the code page. It does not sign anyone in.
 * `code`, when passed, is the 6-digit code. `wording` is the store's own text (Admin → Emails).
 */
export function loginLinkEmail(
  to: string,
  link: string,
  storeName: string,
  wording?: EmailWording | null,
  code?: string,
  theme?: EmailTheme,
): EmailMessage {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const w = resolveWording(wording, 'customer_sign_in', { store_name: storeName, customer_email: to, expires_in: EXPIRES_IN });
  const subject = w.subject ?? `Sign in to ${storeName}`;
  const codeLine = code ? [`Your code is ${code}.`, ``] : [];
  const text = [
    w.heading ?? 'Your code',
    ...codeLine,
    ...(w.intro ? [``, w.intro] : []),
    ``,
    link,
    ``,
    w.footerNote ?? `If you didn't request this, you can ignore this email.`,
  ].join('\n');
  const html = emailShell({
    storeName,
    heading: w.heading ?? 'Your code',
    subheading: w.intro !== undefined ? wordingHtml(w.intro) : 'Codes last 10 minutes and work once. Opening the page does not sign you in.',
    body:
      (code ? `<p style="margin:0 0 16px;font-size:28px;letter-spacing:.2em;">${code}</p>` : '') +
      emailButton(link, w.buttonLabel ?? 'Enter code', theme) +
      `<p style="margin:0;font-size:12px;line-height:1.6;color:${tone.muted};">
        Button not working? Paste this into your browser:<br>
        <a href="${link}" style="color:${tone.muted};word-break:break-all;">${link}</a>
      </p>`,
    footer: w.footerNote !== undefined ? wordingHtml(w.footerNote) : "If you didn't request this, you can ignore this email.",
  }, theme);
  return { to, subject, html, text };
}
