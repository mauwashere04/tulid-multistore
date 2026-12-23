import { describe, expect, it } from 'vitest';
import { checkoutAvailable, enabledMethods } from './index';

/**
 * The one answer behind both "Checkout is currently unavailable." on /cart and the Checkout link in the cart drawer
 * (/partials/cart). Settings are cut down to the three fields the payment code reads.
 */
const settings = (over: Record<string, unknown> = {}) =>
  ({ paymentProvider: 'demo', disabledPaymentMethods: [], configuredSecrets: [], ...over }) as never;

describe('checkoutAvailable', () => {
  it('is false with no settings at all', () => {
    expect(checkoutAvailable(undefined)).toBe(false);
  });

  it('is false when the admin has disabled every method, so neither the cart nor the drawer offers Checkout', () => {
    const everythingOff = settings({ disabledPaymentMethods: ['demo', 'stripe', 'opennode', 'paypal', 'lightning'] });
    expect(enabledMethods(everythingOff, true)).toEqual([]);
    expect(checkoutAvailable(everythingOff, true)).toBe(false);
  });

  it('is true as soon as one real method is configured and enabled', () => {
    const withStripe = settings({
      paymentProvider: 'stripe',
      disabledPaymentMethods: ['demo'],
      configuredSecrets: ['stripe_secret_key', 'stripe_webhook_secret'],
    });
    expect(checkoutAvailable(withStripe, true)).toBe(true);
  });

  it('agrees with enabledMethods for the same settings and vault', () => {
    for (const vault of [true, false]) {
      for (const disabled of [[], ['demo'], ['demo', 'stripe']]) {
        const s = settings({ disabledPaymentMethods: disabled, configuredSecrets: ['stripe_secret_key', 'stripe_webhook_secret'] });
        expect(checkoutAvailable(s, vault)).toBe(enabledMethods(s, vault).length > 0);
      }
    }
  });
});
