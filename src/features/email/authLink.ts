import type { EmailTheme } from './emailTheme';
import { DEFAULT_EMAIL_THEME } from './emailTheme';
import type { EmailMessage } from './provider';
import { emailShell, emailButton } from './layout';

/** Admin sign-in or invitation email: one single-use link. */
export function adminLinkEmail(
  to: string,
  link: string,
  storeName: string,
  kind: 'login' | 'invite',
  expiresText: string,
  theme?: EmailTheme,
): EmailMessage {
  const tone = theme ?? DEFAULT_EMAIL_THEME;
  const invite = kind === 'invite';
  const subject = invite ? `You're invited to manage ${storeName}` : `Sign in to ${storeName} admin`;
  const lead = invite ? `You have been invited to manage ${storeName}.` : `Sign in to the ${storeName} admin.`;
  const text = `${lead}\n\n${link}\n\nThis link expires in ${expiresText} and works once. If you weren't expecting it, ignore this email.`;
  const html = emailShell({
    storeName,
    heading: invite ? 'Accept your invitation' : 'Sign in',
    subheading: `${lead} This link expires in ${expiresText} and can only be used once.`,
    body:
      emailButton(link, invite ? 'Accept invitation' : 'Sign in', theme) +
      `<p style="margin:0;font-size:12px;line-height:1.6;color:${tone.muted};">
        Button not working? Paste this into your browser:<br>
        <a href="${link}" style="color:${tone.muted};word-break:break-all;">${link}</a>
      </p>`,
    footer: "If you weren't expecting this, you can safely ignore this email.",
  }, theme);
  return { to, subject, html, text };
}
