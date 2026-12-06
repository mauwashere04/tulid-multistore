import { describe, expect, it } from 'vitest';
import { CURRENCIES, isActiveCurrency } from './currencies.ts';

describe('active currencies', () => {
  it('lists the checkout currencies and rejects codes that are not on the list', () => {
    const codes = new Set(CURRENCIES.map((row) => row.code));
    expect(codes.has('USD')).toBe(true);
    expect(codes.has('EUR')).toBe(true);
    expect(codes.has('JPY')).toBe(true);
    expect(codes.has('PHP')).toBe(true);
    expect(isActiveCurrency('usd')).toBe(true);
    expect(isActiveCurrency('EUR')).toBe(true);
    expect(isActiveCurrency('US')).toBe(false);
    expect(isActiveCurrency('ZZZ')).toBe(false);
    expect(isActiveCurrency('zz9')).toBe(false);
    expect(isActiveCurrency('SLL')).toBe(false);
    expect(isActiveCurrency('HRK')).toBe(false);
  });

  it('can format USD, EUR, JPY and PHP', () => {
    for (const code of ['USD', 'EUR', 'JPY', 'PHP']) {
      const text = new Intl.NumberFormat('en', { style: 'currency', currency: code }).format(1);
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it('only lists codes NumberFormat accepts', () => {
    for (const row of CURRENCIES) {
      expect(() => new Intl.NumberFormat('en', { style: 'currency', currency: row.code }).format(0)).not.toThrow();
    }
  });
});
