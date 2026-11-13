/**
 * Extra payment rails, test mode only (platform phase 4).
 *
 * PayPal, PayMongo and Xendit return a hosted URL and accept a signed webhook. Nothing in this file calls those
 * providers. GCash and bank transfer are manual: a receipt is reviewed, and approval pays the order once.
 * A second webhook or a second approval is a duplicate and does not create another order.
 *
 * Signature scheme is a local HMAC (or, for the mock, the same HMAC). It is not PayPal's certificate chain.
 */

export const RAILS = ['paypal', 'gcash', 'bank', 'paymongo', 'xendit'] as const;
export type Rail = (typeof RAILS)[number];
export const HOSTED_RAILS = ['paypal', 'paymongo', 'xendit'] as const;
export type HostedRail = (typeof HOSTED_RAILS)[number];
export const MANUAL_RAILS = ['gcash', 'bank'] as const;
export type ManualRail = (typeof MANUAL_RAILS)[number];

const TOKEN = /^FAKE-[A-Za-z0-9_-]{1,40}$/;

export function isRail(value: string): value is Rail {
  return (RAILS as readonly string[]).includes(value);
}

export function isHostedRail(value: string): value is HostedRail {
  return (HOSTED_RAILS as readonly string[]).includes(value);
}

export function isManualRail(value: string): value is ManualRail {
  return (MANUAL_RAILS as readonly string[]).includes(value);
}

/** Rails this store turned on. Unknown names are dropped. Order follows RAILS. */
export function parseEnabledRails(csv: string | null | undefined): Rail[] {
  const want = new Set(
    (csv ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
  return RAILS.filter((rail) => want.has(rail));
}

export function railsCsv(rails: readonly string[]): string {
  return parseEnabledRails(rails.join(',')).join(',');
}

/** Sandbox or test-mode checkout URL. The token is a local id, not a provider session we fetched. */
export function hostedCheckoutUrl(rail: HostedRail, token: string): string {
  if (!TOKEN.test(token)) throw new Error('Checkout token must look like FAKE-…');
  if (rail === 'paypal') return `https://www.sandbox.paypal.com/checkoutnow?token=${token}`;
  if (rail === 'paymongo') return `https://checkout.paymongo.test/${token}`;
  return `https://checkout.xendit.test/${token}`;
}

export interface PaidEvent {
  id: string;
  amountCents: number;
  currency: string;
  status: 'paid';
}

async function hmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Header a test-mode webhook must send. The value is hex HMAC-SHA256 of the raw body. */
export function webhookHeader(rail: HostedRail): string {
  if (rail === 'paypal') return 'paypal-transmission-sig';
  if (rail === 'paymongo') return 'paymongo-signature';
  return 'x-callback-token';
}

export async function signWebhook(secret: string, body: string): Promise<string> {
  return hmacHex(secret, body);
}

export async function verifyHostedWebhook(
  rail: HostedRail,
  secret: string,
  body: string,
  signature: string | null,
): Promise<{ ok: true; event: PaidEvent } | { ok: false; reason: string }> {
  if (!isHostedRail(rail)) return { ok: false, reason: 'bad rail' };
  if (!secret || !signature) return { ok: false, reason: 'missing signature' };
  const expected = await hmacHex(secret, body);
  if (!sameHex(expected, signature.trim().toLowerCase())) return { ok: false, reason: 'bad signature' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return { ok: false, reason: 'bad json' };
  }
  if (!parsed || typeof parsed !== 'object') return { ok: false, reason: 'bad payload' };
  const row = parsed as Record<string, unknown>;
  const id = typeof row.id === 'string' ? row.id.trim() : '';
  const amount = typeof row.amount_cents === 'number' ? row.amount_cents : Number.NaN;
  const currency = typeof row.currency === 'string' ? row.currency.toLowerCase() : '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, reason: 'bad id' };
  if (!Number.isInteger(amount) || amount < 0) return { ok: false, reason: 'bad amount' };
  if (row.status !== 'paid') return { ok: false, reason: 'not paid' };
  if (!/^[a-z]{3}$/.test(currency)) return { ok: false, reason: 'bad currency' };
  return { ok: true, event: { id, amountCents: amount, currency, status: 'paid' } };
}

export interface Claim {
  rail: Rail;
  eventId: string;
  amountCents: number;
}

/** First event pays. The same rail + event id again does not. */
export function claimPayment(
  seen: ReadonlySet<string>,
  claim: Claim,
): { seen: Set<string>; result: 'paid' | 'duplicate' } {
  const key = `${claim.rail}:${claim.eventId}`;
  if (seen.has(key)) return { seen: new Set(seen), result: 'duplicate' };
  const next = new Set(seen);
  next.add(key);
  return { seen: next, result: 'paid' };
}

export type ManualStatus = 'pending_review' | 'paid' | 'rejected';

/** Approve or reject a receipt. Only the first decision from pending_review changes anything. */
export function reviewReceipt(
  status: ManualStatus,
  decision: 'approve' | 'reject',
): { status: ManualStatus; result: 'paid' | 'rejected' | 'duplicate' } {
  if (status !== 'pending_review') return { status, result: 'duplicate' };
  if (decision === 'approve') return { status: 'paid', result: 'paid' };
  return { status: 'rejected', result: 'rejected' };
}
