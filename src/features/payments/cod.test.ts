import { describe, expect, it } from 'vitest';
import { codAvailable, parseCodSettings, totalWithCodFee } from './cod';

const base = parseCodSettings({
  cod_enabled: '1',
  cod_zones: 'zone-a',
  cod_fee_cents: '2500',
  cod_max_cents: '100000',
  cod_instructions: 'Have the exact amount ready.',
});

describe('cash on delivery fee', () => {
  it('adds one flat fee for an address in an allowed zone', () => {
    const result = codAvailable({
      settings: base,
      zoneId: 'zone-a',
      merchandiseCents: 40000,
      hasPhysicalItems: true,
    });
    expect(result).toEqual({ ok: true, feeCents: 2500 });
    expect(
      totalWithCodFee({
        subtotalCents: 40000,
        shippingCents: 1500,
        discountCents: 0,
        taxCents: 0,
        feeCents: result.ok ? result.feeCents : 0,
      }),
    ).toBe(44000);
  });

  it('refuses another zone and a total over the cap', () => {
    expect(
      codAvailable({ settings: base, zoneId: 'zone-b', merchandiseCents: 40000, hasPhysicalItems: true }).ok,
    ).toBe(false);
    expect(
      codAvailable({ settings: base, zoneId: 'zone-a', merchandiseCents: 150000, hasPhysicalItems: true }),
    ).toMatchObject({ ok: false });
  });

  it('does not trust a client total that omitted the fee', () => {
    const without = totalWithCodFee({
      subtotalCents: 1000,
      shippingCents: 200,
      discountCents: 100,
      taxCents: 50,
      feeCents: 0,
    });
    const withFee = totalWithCodFee({
      subtotalCents: 1000,
      shippingCents: 200,
      discountCents: 100,
      taxCents: 50,
      feeCents: 2500,
    });
    expect(withFee - without).toBe(2500);
  });
});
