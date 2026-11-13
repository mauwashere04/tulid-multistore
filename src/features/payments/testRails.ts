/**
 * Test-mode payment rails (PayPal Orders v2, PayMongo, Xendit, and manual
 * GCash / bank transfer). Nothing here contacts a provider. A webhook is a
 * JSON body plus an HMAC the store's test secret can check.
 *
 * Pure: no database and no cloudflare:workers import.
 */

export const WEBHOOK_TEST_RAILS = ['paypal', 'paymongo', 'xendit'] as const;
export const MANUAL_TEST_RAILS = ['gcash', 'bank'] as const;
export const TEST_PAYMENT_RAILS = [...WEBHOOK_TEST_RAILS, ...MANUAL_TEST_RAILS] as const;
export type TestPaymentRail = (typeof TEST_PAYMENT_RAILS)[number];

export function isTestPaymentRail(value: string): value is TestPaymentRail {
  return (TEST_PAYMENT_RAILS as readonly string[]).includes(value);
}

export function isWebhookTestRail(value: string): value is (typeof WEBHOOK_TEST_RAILS)[number] {
  return (WEBHOOK_TEST_RAILS as readonly string[]).includes(value);
}

const enc = new TextEncoder();

export async function signTestWebhook(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface TestWebhookEvent {
  id: string;
  sessionId: string;
  status: string;
}

/** Verify a mocked provider webhook. Throws when the signature does not match. */
export async function verifyTestWebhook(secret: string, body: string, signature: string): Promise<TestWebhookEvent> {
  const expected = await signTestWebhook(secret, body);
  if (!signature || !sameHex(signature.toLowerCase(), expected)) throw new Error('Invalid test webhook signature.');
  let parsed: { id?: unknown; session_id?: unknown; status?: unknown };
  try {
    parsed = JSON.parse(body) as { id?: unknown; session_id?: unknown; status?: unknown };
  } catch {
    throw new Error('Test webhook body is not JSON.');
  }
  if (typeof parsed.id !== 'string' || typeof parsed.session_id !== 'string' || typeof parsed.status !== 'string') {
    throw new Error('Test webhook is missing id, session_id, or status.');
  }
  return { id: parsed.id, sessionId: parsed.session_id, status: parsed.status };
}

/**
 * Record a settlement key once. The second call with the same key is a no-op.
 * The database unique index on provider_session_id is the same rule at rest.
 */
export function takeSettlement(seen: Set<string>, sessionId: string): boolean {
  if (seen.has(sessionId)) return false;
  seen.add(sessionId);
  return true;
}

export function testCheckoutPath(rail: TestPaymentRail, publicId: string): string {
  return isWebhookTestRail(rail) ? `/pay/sandbox/${rail}/${publicId}` : `/pay/manual/${publicId}`;
}
