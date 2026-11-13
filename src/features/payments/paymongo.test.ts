import { describe, expect, it } from 'vitest';
import {
  liveKeyError,
  maskKey,
  paymongoCheckoutBody,
  paymongoMethodType,
  paymongoTestCheckoutUrl,
  readPaymongoKeys,
} from './paymongo';

describe('PayMongo test client', () => {
  it('maps each option to a PayMongo payment method type', () => {
    expect(paymongoMethodType('paymongo_gcash')).toBe('gcash');
    expect(paymongoMethodType('paymongo_maya')).toBe('paymaya');
    expect(paymongoMethodType('paymongo_card')).toBe('card');
    expect(paymongoMethodType('stripe')).toBeNull();
  });

  it('builds a checkout body and does not include a secret', () => {
    const body = paymongoCheckoutBody({
      option: 'paymongo_gcash',
      amountCents: 150000,
      currency: 'php',
      description: 'Order 1048',
      successUrl: 'https://shop.test/order/abc',
      cancelUrl: 'https://shop.test/cart',
    });
    expect(body.data.attributes.payment_method_types).toEqual(['gcash']);
    expect(body.data.attributes.line_items[0]?.amount).toBe(150000);
    expect(JSON.stringify(body)).not.toContain('sk_');
  });

  it('reads test keys from env and rejects live keys', () => {
    expect(readPaymongoKeys({})).toBeNull();
    expect(
      readPaymongoKeys({
        PAYMONGO_SECRET_KEY: 'sk_test_abcdef12',
        PAYMONGO_PUBLIC_KEY: 'pk_test_abcdef12',
        PAYMONGO_WEBHOOK_SECRET: 'whsec_test_value',
      })?.secretKey,
    ).toBe('sk_test_abcdef12');
    expect(() =>
      readPaymongoKeys({
        PAYMONGO_SECRET_KEY: 'sk_live_abcdef12',
        PAYMONGO_PUBLIC_KEY: 'pk_test_abcdef12',
        PAYMONGO_WEBHOOK_SECRET: 'whsec_test_value',
      }),
    ).toThrow(/live keys/);
  });

  it('rejects live keys in any field, including the test webhook secret', () => {
    expect(liveKeyError('sk_live_abcdef123456')).toMatch(/test key/);
    expect(liveKeyError('pk_live_abcdef123456')).toMatch(/test key/);
    expect(liveKeyError('sk_test_abcdef12')).toBeNull();
    expect(liveKeyError('delta-test-secret')).toBeNull();
    expect(() =>
      readPaymongoKeys({
        PAYMONGO_SECRET_KEY: 'sk_test_abcdef12',
        PAYMONGO_PUBLIC_KEY: 'pk_live_abcdef12',
        PAYMONGO_WEBHOOK_SECRET: 'whsec_test_value',
      }),
    ).toThrow(/live keys/);
  });

  it('masks a key to the last 4 and stays on the sandbox URL', () => {
    expect(maskKey('sk_test_abcdef12')).toBe('•••• ef12');
    const url = paymongoTestCheckoutUrl('http://delta.localhost:8787', 'paymongo_maya', 'ord_abc');
    expect(url).toContain('/pay/sandbox/paymongo/ord_abc');
    expect(url).toContain('option=paymongo_maya');
    expect(url).not.toContain('api.paymongo.com');
  });
});
