import { describe, expect, it } from 'vitest';
import {
  HOSTED_RAILS,
  MANUAL_RAILS,
  claimPayment,
  hostedCheckoutUrl,
  parseEnabledRails,
  reviewReceipt,
  signWebhook,
  verifyHostedWebhook,
  webhookHeader,
} from './rails';

const SECRET = 'test-mode-secret';
const body = JSON.stringify({ id: 'evt_once', amount_cents: 1800, currency: 'usd', status: 'paid' });

describe('per-store rails', () => {
  it('keeps only known rails, in a stable order', () => {
    expect(parseEnabledRails('xendit,nope,paypal')).toEqual(['paypal', 'xendit']);
    expect(parseEnabledRails('')).toEqual([]);
    expect(parseEnabledRails(null)).toEqual([]);
  });
});

describe('hosted test-mode checkout', () => {
  it('builds a sandbox or test URL and does not accept an arbitrary token', () => {
    expect(hostedCheckoutUrl('paypal', 'FAKE-order-1')).toBe(
      'https://www.sandbox.paypal.com/checkoutnow?token=FAKE-order-1',
    );
    expect(hostedCheckoutUrl('paymongo', 'FAKE-order-1')).toContain('paymongo.test');
    expect(hostedCheckoutUrl('xendit', 'FAKE-order-1')).toContain('xendit.test');
    expect(() => hostedCheckoutUrl('paypal', 'https://evil.example')).toThrow();
  });
});

describe('webhooks pay exactly once', () => {
  it.each(HOSTED_RAILS)('%s accepts one signed event and ignores the replay', async (rail) => {
    const signature = await signWebhook(SECRET, body);
    const good = await verifyHostedWebhook(rail, SECRET, body, signature);
    expect(good.ok).toBe(true);
    if (!good.ok) return;
    const header = webhookHeader(rail);
    expect(header.length).toBeGreaterThan(0);
    const forged = await verifyHostedWebhook(rail, SECRET, body, signature.replace(/.$/, '0'));
    expect(forged.ok).toBe(false);

    const first = claimPayment(new Set(), { rail, eventId: good.event.id, amountCents: good.event.amountCents });
    const second = claimPayment(first.seen, { rail, eventId: good.event.id, amountCents: good.event.amountCents });
    expect(first.result).toBe('paid');
    expect(second.result).toBe('duplicate');
    expect(second.seen.size).toBe(1);
  });
});

describe('manual GCash and bank review', () => {
  it.each(MANUAL_RAILS)('%s approval pays once', (rail) => {
    const approved = reviewReceipt('pending_review', 'approve');
    const again = reviewReceipt(approved.status, 'approve');
    expect(approved).toEqual({ status: 'paid', result: 'paid' });
    expect(again.result).toBe('duplicate');
    const key = claimPayment(new Set(), { rail, eventId: 'rcpt_1', amountCents: 500 });
    const replay = claimPayment(key.seen, { rail, eventId: 'rcpt_1', amountCents: 500 });
    expect(key.result).toBe('paid');
    expect(replay.result).toBe('duplicate');
  });

  it('reject is final', () => {
    const rejected = reviewReceipt('pending_review', 'reject');
    expect(rejected.result).toBe('rejected');
    expect(reviewReceipt(rejected.status, 'approve').result).toBe('duplicate');
  });
});
