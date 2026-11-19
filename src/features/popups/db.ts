import type { D1PreparedStatement } from '@cloudflare/workers-types';
import type { TenantDb } from '../tenant/tenantDb';
import { withPublicId } from '../ids/publicId';
import { HEADING_MAX, MAX_POPUPS, rowToPopup, type Popup, type PopupConfig, type PopupRow } from './popup';

/**
 * Popup storage. Every statement names its store with `:tenant` (tenantDb refuses one that does not), so there is no
 * way to read, change or count another store's popups from here.
 *
 * The two limits that must hold under concurrency live INSIDE the INSERT, not before it: at most MAX_POPUPS per
 * store, and a chosen image must still be in the media library (AGENTS invariant 10: media is the only owner of
 * stored files, and refuses deletion while a popup holds the key). A check-then-write would leave a window.
 */

/** A popup with the size of its picture, from the media row. image_key is unique per store, so the join is 1:0..1. */
const SELECT_POPUPS = `
  SELECT p.*, m.width AS image_width, m.height AS image_height
    FROM popups p
    LEFT JOIN media m ON m.tenant_id = :tenant AND m.image_key = p.image_key
   WHERE p.tenant_id = :tenant`;

const ORDER = 'ORDER BY p.position, p.id';

/** Every popup of the store, in priority order. At most MAX_POPUPS rows. */
export async function listPopups(db: TenantDb): Promise<Popup[]> {
  const { results } = await db.prepare(`${SELECT_POPUPS} ${ORDER}`).all<PopupRow>();
  return (results ?? []).map(rowToPopup);
}

/** The switched-on popups, in priority order: what the storefront chooses from. */
export async function listEnabledPopups(db: TenantDb): Promise<Popup[]> {
  const { results } = await db.prepare(`${SELECT_POPUPS} AND p.enabled = 1 ${ORDER}`).all<PopupRow>();
  return (results ?? []).map(rowToPopup);
}

export async function getPopupByPublicId(db: TenantDb, publicId: string): Promise<Popup | null> {
  const row = await db.prepare(`${SELECT_POPUPS} AND p.public_id = ?1`).bind(publicId).first<PopupRow>();
  return row ? rowToPopup(row) : null;
}

export async function countPopups(db: TenantDb): Promise<number> {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM popups WHERE tenant_id = :tenant').first<{ n: number }>();
  return row?.n ?? 0;
}

type Bound = string | number | null;

/** Config -> the 19 content columns, in the order COLUMNS lists them. */
function values(c: PopupConfig): Bound[] {
  return [
    c.enabled ? 1 : 0,
    c.type,
    c.heading,
    c.body,
    c.imageKey === '' ? null : c.imageKey,
    c.buttonLabel,
    c.buttonHref,
    c.successMessage,
    c.triggerType,
    c.triggerValue,
    c.frequencyType,
    c.frequencyDays,
    c.pagesMode,
    c.paths.join('\n'),
    c.startsAt === '' ? null : c.startsAt,
    c.endsAt === '' ? null : c.endsAt,
    c.layout,
    c.bgColor,
    c.textColor,
  ];
}

const COLUMNS = [
  'enabled',
  'type',
  'heading',
  'body',
  'image_key',
  'button_label',
  'button_href',
  'success_message',
  'trigger_type',
  'trigger_value',
  'frequency_type',
  'frequency_days',
  'pages_mode',
  'pages_paths',
  'starts_at',
  'ends_at',
  'layout',
  'bg_color',
  'text_color',
] as const;

/** `?2, ?3, ...`: the content columns start at ?2 because ?1 is always the public id. */
const PLACEHOLDERS = COLUMNS.map((_, i) => `?${i + 2}`);
const IMAGE_PLACEHOLDER = `?${COLUMNS.indexOf('image_key') + 2}`;
const LIMIT_PLACEHOLDER = `?${COLUMNS.length + 2}`;

export type CreateResult = { ok: true; publicId: string } | { ok: false; error: 'limit' | 'image' };

/**
 * Add a popup at the END of the priority order. Refused (nothing written) when the store already has MAX_POPUPS, or
 * when `imageKey` is not in the store's media library, both decided inside the one INSERT.
 */
export async function createPopup(db: TenantDb, config: PopupConfig): Promise<CreateResult> {
  const created = await withPublicId('popup', (publicId) =>
    db
      .prepare(
        `INSERT INTO popups (tenant_id, public_id, position, ${COLUMNS.join(', ')})
         SELECT :tenant, ?1, (SELECT COALESCE(MAX(position), -1) + 1 FROM popups WHERE tenant_id = :tenant),
                ${PLACEHOLDERS.join(', ')}
          WHERE (SELECT COUNT(*) FROM popups WHERE tenant_id = :tenant) < ${LIMIT_PLACEHOLDER}
            AND (${IMAGE_PLACEHOLDER} IS NULL
                 OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ${IMAGE_PLACEHOLDER}))
         RETURNING public_id`,
      )
      .bind(publicId, ...values(config), MAX_POPUPS)
      .first<{ public_id: string }>(),
  );
  if (created) return { ok: true, publicId: created.public_id };
  // Nothing was inserted. Say which guard refused.
  return { ok: false, error: (await countPopups(db)) >= MAX_POPUPS ? 'limit' : 'image' };
}

export type UpdateResult = 'ok' | 'missing' | 'image';

/** Save every content field of one popup. Position and signups are untouched. */
export async function updatePopup(db: TenantDb, publicId: string, config: PopupConfig): Promise<UpdateResult> {
  const result = await db
    .prepare(
      `UPDATE popups
          SET ${COLUMNS.map((c, i) => `${c} = ?${i + 2}`).join(', ')}, updated_at = datetime('now')
        WHERE tenant_id = :tenant AND public_id = ?1
          AND (${IMAGE_PLACEHOLDER} IS NULL
               OR EXISTS (SELECT 1 FROM media WHERE tenant_id = :tenant AND image_key = ${IMAGE_PLACEHOLDER}))`,
    )
    .bind(publicId, ...values(config))
    .run();
  if ((result.meta?.changes ?? 0) > 0) return 'ok';
  return (await getPopupByPublicId(db, publicId)) ? 'image' : 'missing';
}

/** Switch one popup on or off. False when the store has no such popup. */
export async function setPopupEnabled(db: TenantDb, publicId: string, enabled: boolean): Promise<boolean> {
  const result = await db
    .prepare("UPDATE popups SET enabled = ?2, updated_at = datetime('now') WHERE tenant_id = :tenant AND public_id = ?1")
    .bind(publicId, enabled ? 1 : 0)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export type DuplicateResult = { ok: true; publicId: string } | { ok: false; error: 'limit' | 'missing' };

/**
 * Copy a popup to the end of the priority order, SWITCHED OFF so a copy never goes live by accident. Signups are not
 * copied. Refused at MAX_POPUPS, inside the INSERT like createPopup.
 */
export async function duplicatePopup(db: TenantDb, publicId: string): Promise<DuplicateResult> {
  const copy = await withPublicId('popup', (newId) =>
    db
      .prepare(
        `INSERT INTO popups (tenant_id, public_id, position, ${COLUMNS.join(', ')})
         SELECT :tenant, ?2, (SELECT COALESCE(MAX(position), -1) + 1 FROM popups WHERE tenant_id = :tenant),
                0, type, substr('Copy of ' || heading, 1, ${HEADING_MAX}), body, image_key, button_label, button_href,
                success_message, trigger_type, trigger_value, frequency_type, frequency_days, pages_mode, pages_paths,
                starts_at, ends_at, layout, bg_color, text_color
           FROM popups
          WHERE tenant_id = :tenant AND public_id = ?1
            AND (SELECT COUNT(*) FROM popups WHERE tenant_id = :tenant) < ?3
         RETURNING public_id`,
      )
      .bind(publicId, newId, MAX_POPUPS)
      .first<{ public_id: string }>(),
  );
  if (copy) return { ok: true, publicId: copy.public_id };
  return { ok: false, error: (await getPopupByPublicId(db, publicId)) ? 'limit' : 'missing' };
}

/**
 * Delete a popup AND its sign-ups, in one batch (one transaction). The owner is told so before confirming, and can
 * export first: a list of addresses with no popup to show it under would be data nobody can see or remove.
 */
export async function deletePopup(db: TenantDb, publicId: string): Promise<boolean> {
  const [, popup] = await db.batch([
    db
      .prepare(
        `DELETE FROM popup_signups
          WHERE tenant_id = :tenant
            AND popup_id IN (SELECT id FROM popups WHERE tenant_id = :tenant AND public_id = ?1)`,
      )
      .bind(publicId),
    db.prepare('DELETE FROM popups WHERE tenant_id = :tenant AND public_id = ?1').bind(publicId),
  ]);
  return (popup.meta?.changes ?? 0) > 0;
}

/**
 * Put popups in the given priority order, first = highest. Ids the store does not have are ignored, and popups not
 * named keep their current order after the named ones, so a stale or partial list can neither lose a popup nor touch
 * another store's rows (every UPDATE is scoped by tenant_id).
 */
export async function reorderPopups(db: TenantDb, orderedPublicIds: readonly string[]): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT public_id FROM popups WHERE tenant_id = :tenant ORDER BY position, id')
    .all<{ public_id: string }>();
  const current = (results ?? []).map((r) => r.public_id);
  const known = new Set(current);
  const named = [...new Set(orderedPublicIds)].filter((id) => known.has(id));
  const final = [...named, ...current.filter((id) => !named.includes(id))];
  if (final.length === 0) return final;
  const statements: D1PreparedStatement[] = final.map((id, position) =>
    db.prepare('UPDATE popups SET position = ?2 WHERE tenant_id = :tenant AND public_id = ?1').bind(id, position),
  );
  await db.batch(statements);
  return final;
}

/** Swap a popup with its neighbour: the no-JavaScript way to change priority. False when it is already at the edge. */
export async function movePopup(db: TenantDb, publicId: string, direction: 'up' | 'down'): Promise<boolean> {
  const { results } = await db
    .prepare('SELECT public_id FROM popups WHERE tenant_id = :tenant ORDER BY position, id')
    .all<{ public_id: string }>();
  const order = (results ?? []).map((r) => r.public_id);
  const at = order.indexOf(publicId);
  const to = direction === 'up' ? at - 1 : at + 1;
  if (at === -1 || to < 0 || to >= order.length) return false;
  [order[at], order[to]] = [order[to], order[at]];
  await reorderPopups(db, order);
  return true;
}
