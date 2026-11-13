/**
 * Cash on delivery. One flat fee. Availability is a pure function of the
 * store settings, the quoted shipping zone, and whether the basket has a
 * physical item. Totals are recalculated here, not trusted from the browser.
 */

export interface CodSettings {
  enabled: boolean;
  /** Shipping zone ids where COD is offered. Empty means every zone. */
  zones: string[];
  feeCents: number;
  /** Empty max means no cap. */
  maxCents: number | null;
  instructions: string;
}

export function parseCodSettings(map: {
  cod_enabled?: string | null;
  cod_zones?: string | null;
  cod_fee_cents?: string | null;
  cod_max_cents?: string | null;
  cod_instructions?: string | null;
}): CodSettings {
  const fee = Number(map.cod_fee_cents ?? '');
  const maxRaw = (map.cod_max_cents ?? '').trim();
  const max = maxRaw === '' ? null : Number(maxRaw);
  return {
    enabled: map.cod_enabled === '1',
    zones: (map.cod_zones ?? '')
      .split(',')
      .map((zone) => zone.trim())
      .filter(Boolean),
    feeCents: Number.isFinite(fee) && fee > 0 ? Math.round(fee) : 0,
    maxCents: max != null && Number.isFinite(max) && max > 0 ? Math.round(max) : null,
    instructions: (map.cod_instructions ?? '').trim().slice(0, 300),
  };
}

export function codAvailable(input: {
  settings: CodSettings;
  zoneId: string | null;
  merchandiseCents: number;
  hasPhysicalItems: boolean;
}): { ok: true; feeCents: number } | { ok: false; reason: string } {
  if (!input.settings.enabled) return { ok: false, reason: 'Cash on delivery is off.' };
  if (!input.hasPhysicalItems) return { ok: false, reason: 'Not available for this order.' };
  if (input.settings.zones.length > 0 && (!input.zoneId || !input.settings.zones.includes(input.zoneId))) {
    return { ok: false, reason: 'Not available for this address.' };
  }
  if (input.settings.maxCents != null && input.merchandiseCents > input.settings.maxCents) {
    return { ok: false, reason: 'Not available for this order total.' };
  }
  return { ok: true, feeCents: input.settings.feeCents };
}

/** Server-side total. The fee is its own line and is not part of shipping. */
export function totalWithCodFee(input: {
  subtotalCents: number;
  shippingCents: number;
  discountCents: number;
  taxCents: number;
  feeCents: number;
}): number {
  return input.subtotalCents + input.shippingCents - input.discountCents + input.taxCents + input.feeCents;
}
