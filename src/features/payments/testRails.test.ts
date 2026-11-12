import { describe, expect, it } from 'vitest';
import {
  MANUAL_TEST_RAILS,
  WEBHOOK_TEST_RAILS,
  signTestWebhook,
  takeSettlement,
  testCheckoutPath,
  verifyTestWebhook,
} from './testRails';

const secret = 'delta-test-secret';

async function event(rail: string, sessionId: string, id: string) {
  const body = JSON.stringify({ id, session_id: sessionId, status: 'COMPLETED' });
  const signature = await signTestWebhook(secret, body);
  return { body, signature, rail };
}

describe('test-mode payment webhooks', () => {
  it('accepts a signed event and rejects a bad signature', async () => {
    const body = JSON.stringify({ id: 'evt_1', session_id: 'sess_1', status: 'COMPLETED' });
    const signature = await signTestWebhook(secret, body);
    await expect(verifyTestWebhook(secret, body, signature)).resolves.toMatchObject({
      id: 'evt_1',
      sessionId: 'sess_1',
      status: 'COMPLETED',
    });
    await expect(verifyTestWebhook(secret, body, '00'.repeat(32))).rejects.toThrow(/signature/);
    await expect(verifyTestWebhook('other-secret', body, signature)).rejects.toThrow(/signature/);
  });

  it('pays each webhook rail exactly once when the same event is delivered twice', async () => {
    for (const rail of WEBHOOK_TEST_RAILS) {
      const seen = new Set<string>();
      const first = await event(rail, `${rail}_order_1`, `evt_${rail}_a`);
      const again = await event(rail, `${rail}_order_1`, `evt_${rail}_b`);
      const a = await verifyTestWebhook(secret, first.body, first.signature);
      const b = await verifyTestWebhook(secret, again.body, again.signature);
      expect(a.sessionId).toBe(`${rail}_order_1`);
      expect(takeSettlement(seen, `${rail}:${a.sessionId}`)).toBe(true);
      expect(takeSettlement(seen, `${rail}:${b.sessionId}`)).toBe(false);
    }
    expect(WEBHOOK_TEST_RAILS).toEqual(['paypal', 'paymongo', 'xendit']);
  });

  it('pays each manual rail exactly once', () => {
    const seen = new Set<string>();
    for (const rail of MANUAL_TEST_RAILS) {
      expect(takeSettlement(seen, `${rail}:manual_1`)).toBe(true);
      expect(takeSettlement(seen, `${rail}:manual_1`)).toBe(false);
      expect(testCheckoutPath(rail, 'tok')).toBe('/pay/manual/tok');
    }
  });
});
