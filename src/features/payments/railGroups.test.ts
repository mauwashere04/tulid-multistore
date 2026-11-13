import { describe, expect, it } from 'vitest';
import { resolvePostedMethod } from './railGroups';

const delta = ['paypal', 'paymongo', 'xendit', 'gcash', 'bank'];

describe('resolvePostedMethod', () => {
  it('keeps an enabled rail', () => {
    expect(resolvePostedMethod('paypal', delta)).toEqual({ method: 'paypal' });
    expect(resolvePostedMethod('paymongo_gcash', delta)).toEqual({ method: 'paymongo' });
  });

  it('rejects cash on delivery when it is off, instead of PayPal', () => {
    expect(resolvePostedMethod('cod', delta)).toEqual({ error: 'Cash on delivery is not available.' });
  });

  it('rejects any other method that the store does not offer', () => {
    const resolved = resolvePostedMethod('stripe', delta);
    expect('error' in resolved ? resolved.error : '').toMatch(/not available/);
  });

  it('uses the first available rail only when the shopper did not post one', () => {
    expect(resolvePostedMethod('', delta)).toEqual({ method: 'paypal' });
  });
});
