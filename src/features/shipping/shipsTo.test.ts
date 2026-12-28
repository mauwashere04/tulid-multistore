import { describe, expect, it } from 'vitest';
import type { ShippingConfig } from './calculator';
import { shipsToText } from './shipsTo';

const zone = (countries: string[]) => ({
  countries,
  rates: [{ label: 'Standard', amountCents: 499 }],
  freeOverCents: 7500,
});

describe('shipsToText (checkout "Ships to" line)', () => {
  it('names the only country of a US-only store', () => {
    const cfg: ShippingConfig = { enabled: true, zones: [zone(['US'])] };
    expect(shipsToText(cfg)).toBe('Ships to: United States');
  });

  it('says worldwide once a Rest of world zone sits beside the US zone', () => {
    const cfg: ShippingConfig = { enabled: true, zones: [zone(['US']), zone(['*'])] };
    expect(shipsToText(cfg)).toBe('Ships worldwide');
  });

  it('says worldwide whichever zone holds the catch-all, even mixed with codes', () => {
    const cfg: ShippingConfig = { enabled: true, zones: [zone(['*']), zone(['US', 'CA'])] };
    expect(shipsToText(cfg)).toBe('Ships worldwide');
  });

  it('lists every explicit country across zones, in zone order, without duplicates', () => {
    const cfg: ShippingConfig = { enabled: true, zones: [zone(['US', 'CA']), zone(['GB', 'us']), zone(['AU'])] };
    expect(shipsToText(cfg)).toBe('Ships to: United States, Canada, United Kingdom, Australia');
  });

  it('says nothing when shipping is off or no zone has a destination', () => {
    expect(shipsToText({ enabled: false, zones: [zone(['*'])] })).toBeNull();
    expect(shipsToText({ enabled: true, zones: [] })).toBeNull();
    expect(shipsToText({ enabled: true, zones: [zone([])] })).toBeNull();
  });
});
