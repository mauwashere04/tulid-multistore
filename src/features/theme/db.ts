import type { TenantDb } from '../tenant/tenantDb';
import {
  parseThemeInstall,
  type SectionInstance,
  type ThemeInstall,
  type ThemeInstallRow,
  type ThemeSettings,
} from './installs';

/**
 * Reads and writes of theme_installs for the admin editor (tulid M2). The storefront never calls these: it reads the
 * live row through the middleware's batch (installs.ts).
 */

const COLUMNS = 'id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at';

/** A store keeps a handful of drafts, not an unbounded history. */
export const MAX_DRAFTS = 5;

/** `ti_` + 20 hex characters, like the other public-ish ids (and under the log-redaction length). */
export function newInstallId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `ti_${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

const now = () => new Date().toISOString();

export interface InstallContent {
  themeId: string;
  themeVersion: string;
  name: string;
  settings: ThemeSettings;
  sections: SectionInstance[];
}

export async function getInstall(db: TenantDb, id: string): Promise<ThemeInstall | null> {
  const row = await db
    .prepare(`SELECT ${COLUMNS} FROM theme_installs WHERE tenant_id = :tenant AND id = ?1`)
    .bind(id)
    .first<ThemeInstallRow>();
  return row ? parseThemeInstall(row) : null;
}

/** Live first, then drafts newest first. */
export async function listInstalls(db: TenantDb): Promise<ThemeInstall[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM theme_installs
       WHERE tenant_id = :tenant
       ORDER BY CASE role WHEN 'live' THEN 0 ELSE 1 END, updated_at DESC`,
    )
    .all<ThemeInstallRow>();
  return (results ?? []).flatMap((row) => {
    const install = parseThemeInstall(row);
    return install ? [install] : [];
  });
}

/** Insert a new draft. Returns false when the store already has MAX_DRAFTS. */
export async function createDraft(db: TenantDb, id: string, content: InstallContent): Promise<boolean> {
  const count = await db
    .prepare("SELECT COUNT(*) AS n FROM theme_installs WHERE tenant_id = :tenant AND role = 'draft'")
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_DRAFTS) return false;
  await db
    .prepare(
      `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json, updated_at)
       VALUES (:tenant, ?1, ?2, ?3, ?4, 'draft', ?5, ?6, ?7)`,
    )
    .bind(
      id,
      content.themeId,
      content.themeVersion,
      content.name,
      JSON.stringify(content.settings),
      JSON.stringify(content.sections),
      now(),
    )
    .run();
  return true;
}

/** Update a DRAFT. The role check is in the statement, so a live install can never be edited through here. */
export async function saveDraft(db: TenantDb, id: string, content: InstallContent): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE theme_installs
       SET theme_id = ?2, theme_version = ?3, name = ?4, settings_json = ?5, sections_json = ?6, updated_at = ?7
       WHERE tenant_id = :tenant AND id = ?1 AND role = 'draft'`,
    )
    .bind(
      id,
      content.themeId,
      content.themeVersion,
      content.name,
      JSON.stringify(content.settings),
      JSON.stringify(content.sections),
      now(),
    )
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Publish a draft: ONE UPDATE statement.
 *
 * The draft becomes live and the current live install (if any) becomes a draft, so the store has exactly one live
 * install before and after, with no moment in which it has none. Both rows get the same new updated_at, which is the
 * cache key every isolate compares on its next request.
 *
 * The EXISTS guard makes the statement a no-op unless `id` is still a draft. SQLite decides which rows to update
 * before it changes any of them (the WHERE is not re-evaluated against already-updated rows), so the guard cannot
 * be defeated by the draft being flipped first. Returns false when nothing changed.
 *
 * The previous live install is kept as a draft, so republishing it is the rollback.
 */
export async function publishDraft(db: TenantDb, id: string): Promise<boolean> {
  // tenant_id sits OUTSIDE the OR: inside it, `role = 'live'` would also match every other store's live install.
  const result = await db
    .prepare(
      `UPDATE theme_installs
       SET role = CASE WHEN id = ?1 THEN 'live' ELSE 'draft' END, updated_at = ?2
       WHERE tenant_id = :tenant AND (id = ?1 OR role = 'live')
         AND EXISTS (SELECT 1 FROM theme_installs WHERE tenant_id = :tenant AND id = ?1 AND role = 'draft')`,
    )
    .bind(id, now())
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function deleteDraft(db: TenantDb, id: string): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM theme_installs WHERE tenant_id = :tenant AND id = ?1 AND role = 'draft'")
    .bind(id)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/** The theme id of the live install, or null when the store has none. For admin screens, which have no storefront locals. */
export async function liveThemeId(db: TenantDb): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT theme_id FROM theme_installs WHERE tenant_id = :tenant AND role = 'live' ORDER BY updated_at DESC LIMIT 1",
    )
    .first<{ theme_id: string }>();
  return row?.theme_id ?? null;
}

/** The id of the live install, or null when the store has none (it then renders its tenant-default theme). */
export async function liveInstallId(db: TenantDb): Promise<string | null> {
  const row = await db
    .prepare(
      "SELECT id FROM theme_installs WHERE tenant_id = :tenant AND role = 'live' ORDER BY updated_at DESC LIMIT 1",
    )
    .first<{ id: string }>();
  return row?.id ?? null;
}
