import { DEFAULT_EMAIL_THEME, type EmailTheme } from '../email/emailTheme';
import { emailButton, emailShell } from '../email/layout';
import { loginLinkEmail } from '../email/loginLink';
import type { EmailMessage } from '../email/provider';
import type { EmailWording } from '../email/wording';

export interface StoreMail {
  storeName: string;
  wording: EmailWording | null;
  theme: EmailTheme | undefined;
}

/** Operator mail, and an admin mail with no store in scope. No logo, no Powered-by line. */
export const PLATFORM_EMAIL_THEME: EmailTheme = { ...DEFAULT_EMAIL_THEME };

function codeBody(code: string, link: string, theme: EmailTheme | undefined): string {
  const muted = (theme ?? DEFAULT_EMAIL_THEME).muted;
  return (
    `<p style="margin:0 0 16px;font-size:28px;letter-spacing:.2em;">${code}</p>` +
    emailButton(link, 'Enter code', theme) +
    `<p style="margin:0;font-size:12px;line-height:1.6;color:${muted};">
        Button not working? Paste this into your browser:<br>
        <a href="${link}" style="color:${muted};word-break:break-all;">${link}</a>
      </p>`
  );
}

const CODE_TEXT = (code: string, link: string) =>
  `Your sign-in code is ${code}.\n\nCodes last 10 minutes and work once.\n\nThis page only opens the code form. It does not sign you in:\n${link}\n\nIf you didn't request this, you can ignore this email.`;

/** The live sign-in code mail. Customer mail uses the store's editable wording. Operator mail never uses a store theme. */
export function buildCodeMail(
  audience: 'customer' | 'admin' | 'operator',
  input: { to: string; code: string; link: string; store: StoreMail | null },
): EmailMessage {
  if (audience === 'customer') {
    return loginLinkEmail(
      input.to,
      input.link,
      input.store?.storeName ?? 'Storepier',
      input.store?.wording ?? null,
      input.code,
      input.store?.theme,
    );
  }
  const owned = audience === 'admin' && input.store !== null;
  const storeName = owned && input.store ? input.store.storeName : 'Storepier';
  const theme = owned && input.store ? input.store.theme : PLATFORM_EMAIL_THEME;
  return {
    to: input.to,
    subject: 'Your sign-in code',
    text: CODE_TEXT(input.code, input.link),
    html: emailShell(
      {
        storeName,
        heading: 'Your sign-in code',
        subheading: 'Codes last 10 minutes and work once. Opening the page does not sign you in.',
        body: codeBody(input.code, input.link, theme),
        footer: "If you didn't request this, you can ignore this email.",
      },
      theme,
    ),
  };
}

const CHANGED_TEXT =
  "Your password was just changed.\n\nIf this was not you, open the sign-in page and choose Forgot password.\n\nThis email does not contain your password.";

/** Notice that a password changed. The text matches the previous bare-HTML mail. */
export function buildPasswordChangedMail(input: { to: string; store: StoreMail | null }): EmailMessage {
  const theme = input.store?.theme ?? PLATFORM_EMAIL_THEME;
  const ink = theme.ink;
  const paragraph = (text: string) =>
    `<p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:${ink};">${text}</p>`;
  return {
    to: input.to,
    subject: 'Your password was changed',
    text: CHANGED_TEXT,
    html: emailShell(
      {
        storeName: input.store?.storeName ?? 'Storepier',
        heading: 'Your password was changed',
        body:
          paragraph('Your password was just changed.') +
          paragraph('If this was not you, open the sign-in page and choose Forgot password.') +
          paragraph('This email does not contain your password.'),
      },
      theme,
    ),
  };
}
