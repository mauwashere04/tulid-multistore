import { escapeHtml } from './signinPages';
import type { TurnstileVerdict } from './turnstile';

/**
 * Whether a sign-in may continue. Off is a pass. On with no secret fails closed.
 * An outage lets a store admin through and stops a customer, who would spend the
 * shared email budget. A missing or invalid token fails for both.
 */
export function turnstileDecision(
  audience: 'customer' | 'admin',
  opts: { enabled: boolean; hasSecret: boolean; verdict: TurnstileVerdict | null },
): 'pass' | 'fail' {
  if (!opts.enabled) return 'pass';
  if (!opts.hasSecret) return 'fail';
  if (opts.verdict === 'pass') return 'pass';
  if (opts.verdict === 'unavailable') return audience === 'admin' ? 'pass' : 'fail';
  return 'fail';
}

/** The widget markup for a customer sign-in form. Empty when the store has no site key. */
export function turnstileWidget(siteKey: string | null | undefined): string {
  if (!siteKey) return '';
  return `<div class="cf-turnstile" data-sitekey="${escapeHtml(siteKey)}" data-action="signin"></div><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}
