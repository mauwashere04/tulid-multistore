import { turnstileDecision } from '../auth/authTurnstile';
import { turnstileVerdict } from '../auth/turnstile';

export interface PopupTurnstileInput {
  enabled: boolean;
  secret: string | null;
  token: string;
  ip: string | null;
  verify?: typeof turnstileVerdict;
}

/** Shown when a newsletter signup is refused by Turnstile. */
export const POPUP_BOT_CHECK = 'Please complete the security check and try again.';

/**
 * Customer-facing popup check. Off does no siteverify call. On, a missing secret,
 * a bad token, or an outage all refuse: a signup spends nothing, but it must not
 * accept a bot while protection is on.
 */
export async function popupTurnstileOk(input: PopupTurnstileInput): Promise<boolean> {
  if (!input.enabled) return true;
  const verdict = input.secret
    ? await (input.verify ?? turnstileVerdict)(input.token || null, input.secret, input.ip)
    : 'fail';
  if (verdict === 'unavailable') console.error(JSON.stringify({ event: 'turnstile_unavailable', audience: 'popup' }));
  return turnstileDecision('customer', { enabled: true, hasSecret: !!input.secret, verdict }) === 'pass';
}
