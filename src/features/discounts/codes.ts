import type { TenantDb } from '../tenant/tenantDb';
import { toMinorUnits } from '../../money';
import { quoteShipping, type ShippingConfig } from '../shipping/calculator';

/** Settings key. A JSON array, max 20 codes. No migration. */
export const DISCOUNT_CODES_KEY = 'discount_codes';
export const MAX_DISCOUNT_CODES = 20;

export const FIRST_ORDER_ONLY_ERROR = 'This code is for first orders only';
export const INACTIVE_CODE_ERROR = 'This code is not active.';
export const INVALID_CODE_ERROR = 'That discount code is not valid.';

export interface DiscountCode {
  code: string;
  kind: 'percent' | 'fixed';
  value: number;
  firstOrderOnly: boolean;
  active: boolean;
}

export type DiscountDecision =
  | { ok: true; discountCents: number; code: string | null }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A-Z0-9, 3–20, stored and matched in uppercase. */
export function normalizeDiscountCode(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  return /^[A-Z0-9]{3,20}$/.test(code) ? code : null;
}

function codeFromUnknown(value: unknown): DiscountCode | null {
  if (!isRecord(value)) return null;
  const code = typeof value.code === 'string' ? normalizeDiscountCode(value.code) : null;
  if (!code) return null;
  if (value.kind !== 'percent' && value.kind !== 'fixed') return null;
  if (typeof value.value !== 'number' || !Number.isInteger(value.value) || value.value < 1) return null;
  if (value.kind === 'percent' && value.value > 100) return null;
  if (typeof value.firstOrderOnly !== 'boolean' || typeof value.active !== 'boolean') return null;
  return {
    code,
    kind: value.kind,
    value: value.value,
    firstOrderOnly: value.firstOrderOnly,
    active: value.active,
  };
}

export function parseDiscountCodes(raw: string | null | undefined): DiscountCode[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const codes: DiscountCode[] = [];
  for (const item of parsed) {
    const code = codeFromUnknown(item);
    if (!code) continue;
    codes.push(code);
    if (codes.length >= MAX_DISCOUNT_CODES) break;
  }
  return codes;
}

/** Percent rounds half up on cents. The discount never exceeds the merchandise subtotal. */
export function discountCentsFor(code: DiscountCode, subtotalCents: number): number {
  if (subtotalCents <= 0) return 0;
  if (code.kind === 'percent') {
    return Math.min(subtotalCents, Math.round((subtotalCents * code.value) / 100));
  }
  return Math.min(subtotalCents, code.value);
}

export function discountCodeFromFields(
  fields: { code: string; kind: string; value: string; firstOrderOnly: boolean; active: boolean },
  currency: string,
): DiscountCode | { error: string } {
  const code = normalizeDiscountCode(fields.code);
  if (!code) return { error: 'Use 3-20 letters or numbers for the code.' };
  if (fields.kind !== 'percent' && fields.kind !== 'fixed') return { error: 'Choose percent or a fixed amount.' };
  if (fields.kind === 'percent') {
    const raw = fields.value.trim();
    if (!/^\d+$/.test(raw)) return { error: 'Enter a percent from 1 to 100.' };
    const value = Number(raw);
    if (value < 1 || value > 100) return { error: 'Enter a percent from 1 to 100.' };
    return { code, kind: 'percent', value, firstOrderOnly: fields.firstOrderOnly, active: fields.active };
  }
  const major = Number(fields.value.trim());
  if (!Number.isFinite(major) || major <= 0) return { error: 'Enter an amount greater than zero.' };
  const value = toMinorUnits(major, currency);
  if (value < 1) return { error: 'Enter an amount greater than zero.' };
  return { code, kind: 'fixed', value, firstOrderOnly: fields.firstOrderOnly, active: fields.active };
}

export function upsertDiscountCode(
  existing: DiscountCode[],
  next: DiscountCode,
): DiscountCode[] | { error: string } {
  const index = existing.findIndex((code) => code.code === next.code);
  if (index === -1 && existing.length >= MAX_DISCOUNT_CODES) {
    return { error: 'You can save up to 20 discount codes.' };
  }
  const codes = existing.slice();
  if (index === -1) codes.push(next);
  else codes[index] = next;
  return codes;
}

export function removeDiscountCode(existing: DiscountCode[], raw: string): DiscountCode[] {
  const code = normalizeDiscountCode(raw);
  if (!code) return existing;
  return existing.filter((item) => item.code !== code);
}

async function hasPaidOrder(db: TenantDb, email: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT id FROM orders
       WHERE tenant_id = :tenant AND email = ? COLLATE NOCASE AND status IN ('paid', 'refunded')
       LIMIT 1`,
    )
    .bind(email)
    .first<{ id: number }>();
  return row != null;
}

/**
 * Resolve a posted code against the store's list. Blank is "no code".
 * First-order codes are refused when that email already has a paid order.
 */
export async function resolveDiscountCode(
  db: TenantDb,
  codes: DiscountCode[],
  raw: string,
  subtotalCents: number,
  customerEmail: string | null,
): Promise<DiscountDecision> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, discountCents: 0, code: null };
  const code = normalizeDiscountCode(trimmed);
  const found = code ? codes.find((item) => item.code === code) : undefined;
  if (!found) return { ok: false, error: INVALID_CODE_ERROR };
  if (!found.active) return { ok: false, error: INACTIVE_CODE_ERROR };
  if (found.firstOrderOnly) {
    const email = customerEmail?.trim() ?? '';
    if (!email) return { ok: false, error: 'Enter an email to use this code.' };
    if (await hasPaidOrder(db, email)) return { ok: false, error: FIRST_ORDER_ONLY_ERROR };
  }
  return { ok: true, discountCents: discountCentsFor(found, subtotalCents), code: found.code };
}

/**
 * The delivery option a discounted subtotal qualifies for. Free shipping is
 * judged on the subtotal after the discount and before tax. Null when the
 * zone has no delivery rate.
 */
export function quoteDiscountedDelivery(
  cfg: ShippingConfig,
  country: string,
  subtotalAfterDiscountCents: number,
  itemWeightGrams: number | null = null,
): { label: string; amountCents: number } | null {
  const quote = quoteShipping(cfg, {
    subtotalCents: subtotalAfterDiscountCents,
    country,
    itemWeightGrams,
    missingWeight: [],
  });
  const delivery = quote.options.find((option) => !option.pickup);
  if (!delivery) return null;
  return { label: delivery.label, amountCents: delivery.amountCents };
}

/** Remember the discount on the cart snapshot so settlement can fill orders.discount_cents. */
export function stampDiscountCents(itemsJson: string | null, discountCents: number): string | null {
  if (!itemsJson || discountCents <= 0) return itemsJson;
  let parsed: unknown;
  try {
    parsed = JSON.parse(itemsJson);
  } catch {
    return itemsJson;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return itemsJson;
  const first = parsed[0];
  if (typeof first !== 'object' || first === null || Array.isArray(first)) return itemsJson;
  const next = parsed.slice();
  next[0] = { ...first, dc: discountCents };
  return JSON.stringify(next);
}
