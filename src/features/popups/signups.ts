import type { TenantDb } from '../tenant/tenantDb';
import { parsePublicId } from '../ids/publicId';
import { isValidEmail, normalizeEmail } from './email';
import { signupsCsv, type SignupRow } from './csv';
import { getPopupByPublicId } from './db';

/**
 * Newsletter sign-ups: storage, the abuse guards, and the one function the endpoint calls (processSignup).
 * Everything here is scoped to one store through its TenantDb. No email provider is involved; the owner reads the list
 * in Admin and exports it as CSV.
 */

/** A form field no shopper sees. A bot that fills in every input fills this one too. */
export const HONEYPOT_FIELD = 'company_website';

export interface SignupLimit {
  max: number;
  windowSeconds: number;
}

/** At most `max` attempts per address per store in each window of `windowSeconds`. */
export const SIGNUP_LIMIT: SignupLimit = { max: 5, windowSeconds: 600 };

/** The export is capped so one request cannot be asked for an unbounded read. */
export const EXPORT_MAX_ROWS = 100_000;
export const PAGE_ROWS = 100;

/**
 * A salted SHA-256 of the connecting address, so rate-limit rows never hold an IP. The store id is part of the input:
 * the same visitor is a different key in every store, and nothing links their activity across stores.
 */
export async function hashIp(tenantId: string, ip: string): Promise<string> {
  const bytes = new TextEncoder().encode(`popup-signup:${tenantId}:${ip}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Count one attempt for `ipHash` in the current window and say whether it is allowed. The count and the limit are one
 * conditional upsert, so two concurrent attempts cannot both take the last slot. The same batch drops windows that
 * have ended, so the table holds at most a few rows per active visitor.
 */
export async function takeSignupSlot(db: TenantDb, ipHash: string, nowMs: number, limit: SignupLimit = SIGNUP_LIMIT): Promise<boolean> {
  const bucket = Math.floor(nowMs / 1000 / limit.windowSeconds);
  const [, upsert] = await db.batch<{ hits: number }>([
    db.prepare('DELETE FROM popup_signup_limits WHERE tenant_id = :tenant AND bucket < ?1').bind(bucket),
    db
      .prepare(
        `INSERT INTO popup_signup_limits (tenant_id, ip_hash, bucket, hits) VALUES (:tenant, ?1, ?2, 1)
         ON CONFLICT(tenant_id, ip_hash, bucket) DO UPDATE SET hits = hits + 1 WHERE hits < ?3
         RETURNING hits`,
      )
      .bind(ipHash, bucket, limit.max),
  ]);
  return (upsert.results?.length ?? 0) > 0;
}

export type RecordResult = 'created' | 'duplicate' | 'unavailable';

/**
 * Store `email` (already normalized) against a newsletter popup that is switched on. One row per store + email: an
 * address already on the list is `duplicate` and nothing changes. `unavailable` = no such popup in THIS store, or it
 * is off or not a newsletter popup. The popup lookup is part of the INSERT, so a popup id from another store matches
 * nothing.
 */
export async function recordSignup(db: TenantDb, popupPublicId: string, email: string): Promise<RecordResult> {
  const row = await db
    .prepare(
      `INSERT INTO popup_signups (tenant_id, popup_id, email)
       SELECT :tenant, p.id, ?2 FROM popups p
        WHERE p.tenant_id = :tenant AND p.public_id = ?1 AND p.enabled = 1 AND p.type = 'newsletter'
       ON CONFLICT(tenant_id, email) DO NOTHING
       RETURNING id`,
    )
    .bind(popupPublicId, email)
    .first<{ id: number }>();
  if (row) return 'created';
  const popup = await db
    .prepare("SELECT 1 AS ok FROM popups WHERE tenant_id = :tenant AND public_id = ?1 AND enabled = 1 AND type = 'newsletter'")
    .bind(popupPublicId)
    .first();
  return popup ? 'duplicate' : 'unavailable';
}

export interface SignupInput {
  /** The popup id from the URL, unchecked. */
  popupId: string;
  email: string;
  /** What the hidden field held. Anything but '' means a bot. */
  honeypot: string;
  /** The connecting client's address (cf-connecting-ip). */
  ip: string;
  now?: Date;
}

export type SignupOutcome = 'created' | 'duplicate' | 'honeypot' | 'invalid' | 'rate_limited' | 'unavailable';

export interface SignupResult {
  status: 200 | 400 | 404 | 429;
  body: { ok: boolean; error?: string };
  outcome: SignupOutcome;
}

/**
 * The whole sign-up decision, in order:
 *   1. honeypot filled -> answered exactly like a success, nothing stored, no database work, so a bot learns nothing;
 *   2. per-address rate limit (counted before validation, so guessing is limited too);
 *   3. email format;
 *   4. store it. An address already on the list also answers as a success: the form must not reveal who has signed up.
 */
export async function processSignup(db: TenantDb, input: SignupInput): Promise<SignupResult> {
  if (input.honeypot.trim() !== '') return { status: 200, body: { ok: true }, outcome: 'honeypot' };

  const popupId = parsePublicId(input.popupId, 'popup');
  if (!popupId) return unavailable();

  const allowed = await takeSignupSlot(db, await hashIp(db.tenantId, input.ip || 'unknown'), (input.now ?? new Date()).getTime());
  if (!allowed) {
    return { status: 429, body: { ok: false, error: 'Too many attempts. Please try again in a few minutes.' }, outcome: 'rate_limited' };
  }

  const email = normalizeEmail(input.email);
  if (!isValidEmail(email)) {
    return { status: 400, body: { ok: false, error: 'Enter a valid email address.' }, outcome: 'invalid' };
  }

  const recorded = await recordSignup(db, popupId, email);
  if (recorded === 'unavailable') return unavailable();
  return { status: 200, body: { ok: true }, outcome: recorded };
}

function unavailable(): SignupResult {
  return { status: 404, body: { ok: false, error: 'This sign-up form is no longer available.' }, outcome: 'unavailable' };
}

// ── owner's view ───────────────────────────────────────────────────────────────────────────────────────────────

/** Newest first. `popupId` is the popup's row id (Popup.id), which the caller got from this store's own popup list. */
export async function listSignups(db: TenantDb, popupId: number, limit = PAGE_ROWS): Promise<SignupRow[]> {
  const { results } = await db
    .prepare(
      `SELECT email, created_at FROM popup_signups
        WHERE tenant_id = :tenant AND popup_id = ?1
        ORDER BY created_at DESC, id DESC LIMIT ?2`,
    )
    .bind(popupId, limit)
    .all<{ email: string; created_at: string }>();
  return (results ?? []).map((r) => ({ email: r.email, createdAt: r.created_at }));
}

/** Everything the CSV export contains, oldest first so a re-export appends. */
export async function exportSignups(db: TenantDb, popupId: number): Promise<SignupRow[]> {
  const { results } = await db
    .prepare(
      `SELECT email, created_at FROM popup_signups
        WHERE tenant_id = :tenant AND popup_id = ?1
        ORDER BY created_at, id LIMIT ?2`,
    )
    .bind(popupId, EXPORT_MAX_ROWS)
    .all<{ email: string; created_at: string }>();
  return (results ?? []).map((r) => ({ email: r.email, createdAt: r.created_at }));
}

/**
 * The CSV download for one popup, or null when THIS store has no such popup. The popup is looked up through the same
 * tenant handle as the rows, so another store's popup id yields null, never someone else's addresses.
 */
export async function buildSignupsExport(db: TenantDb, popupPublicId: string): Promise<{ csv: string; filename: string } | null> {
  const id = parsePublicId(popupPublicId, 'popup');
  const popup = id ? await getPopupByPublicId(db, id) : null;
  if (!popup) return null;
  return { csv: signupsCsv(await exportSignups(db, popup.id)), filename: `signups-${popup.publicId}.csv` };
}

export async function countSignups(db: TenantDb, popupId: number): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM popup_signups WHERE tenant_id = :tenant AND popup_id = ?1')
    .bind(popupId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Sign-up totals for the whole list page in one query: popup row id -> count. */
export async function countSignupsByPopup(db: TenantDb): Promise<Map<number, number>> {
  const { results } = await db
    .prepare('SELECT popup_id, COUNT(*) AS n FROM popup_signups WHERE tenant_id = :tenant GROUP BY popup_id')
    .all<{ popup_id: number; n: number }>();
  return new Map((results ?? []).map((r) => [r.popup_id, r.n]));
}
