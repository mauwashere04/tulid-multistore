/**
 * Operator sign-in screens. The decisions stay in flow.ts. This file only describes the page
 * and the local-dev hints. Production (`dev: false`) never receives the hint or a code.
 */
import { CODE_TTL_SECONDS } from './codes';
import { SIGNIN_COPY } from './signinPages';

export const DEV_OPERATOR_EMAIL = 'operator@tulid.test';
export const DEV_OPERATOR_PASSWORD = 'local-dev-password-1';

export interface OperatorBanner {
  tone: 'info' | 'success' | 'warning' | 'error';
  text: string;
}

export interface OperatorPasswordField {
  id: string;
  name: string;
  label: string;
  autocomplete: string;
  error?: string;
  autofocus?: boolean;
}

export interface OperatorScreen {
  title: string;
  heading: string;
  lead?: string;
  /** Shown as text, never as a second email input. */
  sentTo?: string;
  banner?: OperatorBanner;
  form?: {
    action: string;
    email?: { value: string; error?: string; autofocus?: boolean; autocomplete: string };
    passwords?: OperatorPasswordField[];
    code?: { error?: string; autofocus?: boolean };
    hidden?: { name: string; value: string }[];
    primary: { label: string; intent: string; pending: string };
    secondary?: { label: string; intent: string; pending: string; formNoValidate?: boolean };
    /** Render the Turnstile widget in this form. The page still needs a site key. */
    turnstile?: boolean;
  };
  /** Store site key. Unset means the screen renders no widget. */
  turnstileSiteKey?: string;
  links: { href: string; label: string }[];
  fine?: string;
  /** When true, the page may show the local-dev hint. The page still checks the dev build. */
  devHint: boolean;
  devCode: string | null;
  resend?: { action: string; email: string; seconds: number; intent?: string };
  /** A second form, used by Security for "Sign out of all sessions". */
  extra?: { action: string; hidden: { name: string; value: string }[]; label: string; pending: string };
  /** Envelope shown above the check-email heading. */
  icon?: 'mail';
  /** Left panel. Omitted on the platform screens, which use the platform wording. */
  panel?: AuthPanel;
  /** Local-dev fill-in address. Ignored unless `devHint` is true. */
  devEmail?: string | null;
}

export interface AuthPanel {
  kicker: string;
  headline: string;
  sub: string;
  store?: { name: string; domain: string };
}

export function platformPanel(): AuthPanel {
  return {
    kicker: 'Platform',
    headline: 'Run every store from one sign-in.',
    sub: 'Password first. A 6-digit email code is the other way in.',
  };
}

export function storePanel(store?: { name: string; domain: string }): AuthPanel {
  return {
    kicker: '',
    headline: 'Run your store from one sign-in.',
    sub: 'Password first. A 6-digit email code is the other way in.',
    store,
  };
}

/** The store-admin variant of a screen the operator console already describes. */
export function asStoreScreen(
  screen: OperatorScreen,
  store?: { name: string; domain: string },
  devEmail?: string | null,
): OperatorScreen {
  const login = screen.heading === 'Sign in';
  return {
    ...screen,
    heading: login ? 'Sign in to your store' : screen.heading,
    lead: login
      ? store
        ? `Enter the email you use for ${store.name} admin.`
        : 'Enter the email you use for your store admin.'
      : screen.lead,
    panel: storePanel(store),
    devEmail: screen.devHint ? devEmail ?? null : null,
  };
}

/** The quiet local-dev credentials. Empty when `dev` is false, so production HTML cannot include them. */
export function operatorDevHint(dev: boolean, email?: string | null): { email: string; password: string } | null {
  if (!dev) return null;
  return { email: email || DEV_OPERATOR_EMAIL, password: DEV_OPERATOR_PASSWORD };
}

/** The 6-digit code a local dev page may show. Empty unless `dev` is true and the code is 6 digits. */
export function operatorDevCode(dev: boolean, code: string | null | undefined): string | null {
  if (!dev || !code || !/^\d{6}$/.test(code)) return null;
  return code;
}

const devCodes = new Map<string, { code: string; at: number }>();

/** Remember a code for the code screen. Does nothing when `dev` is false. */
export function rememberDevCode(dev: boolean, audience: string, email: string, code: string, now = Date.now()): void {
  if (!dev || !operatorDevCode(true, code)) return;
  devCodes.set(`${audience}:${email}`, { code, at: now });
}

/** The code remembered for this address, or null. Production (`dev: false`) always returns null. */
export function peekDevCode(dev: boolean, audience: string, email: string | undefined, now = Date.now()): string | null {
  if (!dev || !email) return null;
  const row = devCodes.get(`${audience}:${email}`);
  if (!row || now - row.at > CODE_TTL_SECONDS * 1000) return null;
  return row.code;
}

export function clearDevCodes(): void {
  devCodes.clear();
}

function bannerFor(error?: string, notice?: string): OperatorBanner | undefined {
  if (error) return { tone: 'error', text: error };
  if (notice) return { tone: 'success', text: notice };
  return undefined;
}

export function operatorLoginScreen(opts: {
  dev: boolean;
  email: string;
  error?: string;
  notice?: string;
  action: string;
  forgotHref: string;
}): OperatorScreen {
  const emailError = opts.error === SIGNIN_COPY.badEmail ? opts.error : undefined;
  const passwordError = opts.error && !emailError ? opts.error : undefined;
  return {
    title: 'Sign in',
    heading: 'Sign in',
    lead: 'Sign in with your email and password, or email yourself a code.',
    banner: bannerFor(opts.error, opts.notice),
    form: {
      action: opts.action,
      email: { value: opts.email, error: emailError, autofocus: !passwordError, autocomplete: 'username' },
      passwords: [
        {
          id: 'password',
          name: 'password',
          label: 'Password',
          autocomplete: 'current-password',
          error: passwordError,
          autofocus: Boolean(passwordError),
        },
      ],
      primary: { label: 'Sign in', intent: 'password', pending: 'Signing in…' },
      secondary: { label: 'Email me a code', intent: 'code', pending: 'Sending…', formNoValidate: true },
      turnstile: true,
    },
    links: [{ href: opts.forgotHref, label: 'Forgot password' }],
    fine: SIGNIN_COPY.codeLife,
    devHint: opts.dev,
    devCode: null,
  };
}

export function operatorCodeScreen(opts: {
  dev: boolean;
  action: string;
  email?: string;
  error?: string;
  notice?: string;
  code?: string | null;
  backHref: string;
  forgotHref?: string;
  resend?: { action: string; seconds: number; intent?: string };
}): OperatorScreen {
  const known = Boolean(opts.email);
  const checking = Boolean(opts.notice);
  return {
    title: checking ? 'Check your email' : 'Enter your code',
    heading: checking ? 'Check your email' : 'Enter your code',
    lead: checking ? 'Enter the 6-digit code from the email. It expires in 10 minutes.' : SIGNIN_COPY.codeLife,
    sentTo: known ? opts.email : undefined,
    banner: bannerFor(opts.error, opts.notice),
    form: {
      action: opts.action,
      ...(known
        ? { hidden: [{ name: 'email', value: opts.email! }] }
        : { email: { value: '', error: undefined, autofocus: !opts.error, autocomplete: 'email' } }),
      code: { error: opts.error, autofocus: Boolean(opts.error) || known },
      primary: { label: 'Sign in', intent: 'code', pending: 'Signing in…' },
    },
    links: [
      { href: opts.backHref, label: 'Use a different email' },
      ...(opts.forgotHref ? [{ href: opts.forgotHref, label: 'Forgot password' }] : []),
    ],
    fine: SIGNIN_COPY.codeLife,
    devHint: false,
    devCode: operatorDevCode(opts.dev, opts.code),
    icon: checking ? 'mail' : undefined,
    resend: opts.resend && opts.email ? { action: opts.resend.action, email: opts.email, seconds: opts.resend.seconds, intent: opts.resend.intent } : undefined,
  };
}

export function operatorForgotScreen(opts: { email: string; error?: string; action: string; loginHref: string }): OperatorScreen {
  return {
    title: 'Forgot password',
    heading: 'Forgot password',
    lead: 'We email you a code. Then you choose a new password and sign in again.',
    banner: bannerFor(opts.error),
    form: {
      action: opts.action,
      email: { value: opts.email, error: opts.error, autofocus: true, autocomplete: 'email' },
      primary: { label: 'Email me a code', intent: 'code', pending: 'Sending…' },
      turnstile: true,
    },
    links: [{ href: opts.loginHref, label: 'Back to sign in' }],
    fine: SIGNIN_COPY.codeLife,
    devHint: false,
    devCode: null,
  };
}

export function operatorResetScreen(opts: {
  action: string;
  error?: string;
  notice?: string;
  loginHref: string;
  current?: boolean;
}): OperatorScreen {
  const mismatch = opts.error === SIGNIN_COPY.passwordMismatch;
  const currentBad = opts.error === 'Current password is incorrect.';
  const policy = opts.error && !mismatch && !currentBad ? opts.error : undefined;
  const passwords: OperatorPasswordField[] = [
    ...(opts.current
      ? [
          {
            id: 'current',
            name: 'current',
            label: 'Current password',
            autocomplete: 'current-password',
            error: currentBad ? opts.error : undefined,
            autofocus: Boolean(currentBad),
          },
        ]
      : []),
    {
      id: 'password',
      name: 'password',
      label: 'New password',
      autocomplete: 'new-password',
      error: policy,
      autofocus: Boolean(policy),
    },
    {
      id: 'confirm',
      name: 'confirm',
      label: 'New password again',
      autocomplete: 'new-password',
      error: mismatch ? opts.error : undefined,
      autofocus: Boolean(mismatch),
    },
  ];
  return {
    title: opts.current ? 'Security' : 'Set a password',
    heading: opts.current ? 'Security' : 'Set a password',
    lead: opts.current ? 'Change your password, or sign out everywhere.' : 'At least 15 characters. Then sign in with it.',
    banner: bannerFor(opts.error, opts.notice),
    form: {
      action: opts.action,
      passwords,
      primary: {
        label: opts.current ? 'Change password' : 'Save password',
        intent: 'password',
        pending: 'Saving…',
      },
    },
    links: [{ href: opts.loginHref, label: opts.current ? 'Back to stores' : 'Back to sign in' }],
    fine: 'At least 15 characters. Any characters are fine.',
    devHint: false,
    devCode: null,
  };
}

export function operatorLogoutScreen(opts: { action: string; cancelHref: string }): OperatorScreen {
  return {
    title: 'Sign out',
    heading: 'Sign out',
    lead: 'Sign out of this device?',
    form: {
      action: opts.action,
      primary: { label: 'Sign out', intent: 'logout', pending: 'Signing out…' },
    },
    links: [{ href: opts.cancelHref, label: 'Cancel' }],
    devHint: false,
    devCode: null,
  };
}

export function operatorSecurityScreen(opts: {
  action: string;
  homeHref: string;
  error?: string;
  notice?: string;
  backLabel?: string;
}): OperatorScreen {
  const screen = operatorResetScreen({
    action: opts.action,
    error: opts.error,
    notice: opts.notice,
    loginHref: opts.homeHref,
    current: true,
  });
  screen.links = [{ href: opts.homeHref, label: opts.backLabel ?? 'Back to stores' }];
  screen.extra = {
    action: opts.action,
    hidden: [{ name: 'everywhere', value: '1' }],
    label: 'Sign out of all sessions',
    pending: 'Signing out…',
  };
  return screen;
}

export function operatorInvalidScreen(opts: { loginHref: string }): OperatorScreen {
  return {
    title: 'Sign in',
    heading: 'Sign in',
    banner: { tone: 'error', text: SIGNIN_COPY.invalidLink },
    links: [{ href: opts.loginHref, label: SIGNIN_COPY.sendAnother }],
    devHint: false,
    devCode: null,
  };
}

/**
 * One-button confirm screen for a link (store jump, invitation). GET shows it; the POST spends the token.
 * The token travels as a hidden field. Never prefilled with an email input.
 */
export function operatorConfirmScreen(opts: {
  title: string;
  heading: string;
  lead: string;
  action: string;
  token: string;
  button: string;
  pending: string;
}): OperatorScreen {
  return {
    title: opts.title,
    heading: opts.heading,
    lead: opts.lead,
    form: {
      action: opts.action,
      hidden: [{ name: 'token', value: opts.token }],
      primary: { label: opts.button, intent: 'confirm', pending: opts.pending },
    },
    links: [],
    devHint: false,
    devCode: null,
  };
}

/** Cooldown copy for the sign-in screen. Used by the dev preview and by the real rate limit. */
export function operatorCooldownScreen(opts: { action: string; forgotHref: string; minutes: number }): OperatorScreen {
  return operatorLoginScreen({
    dev: false,
    email: '',
    error: SIGNIN_COPY.passwordWait(opts.minutes),
    action: opts.action,
    forgotHref: opts.forgotHref,
  });
}
