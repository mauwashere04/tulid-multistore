import { tenantDb } from '../tenant/context';
import type { TenantDb } from '../tenant/tenantDb';
import type { Role } from './roles';

export interface AdminUser {
  id: number;
  email: string;
  role: Role;
  status: 'active' | 'disabled';
  credential_version: number;
  created_at: string;
  last_login_at: string | null;
}

const COLUMNS = 'id, email, role, status, credential_version, created_at, last_login_at';

export function getUserById(id: number, db: TenantDb = tenantDb()): Promise<AdminUser | null> {
  return db.prepare(`SELECT ${COLUMNS} FROM admin_users WHERE tenant_id = :tenant AND id = ?1`).bind(id).first<AdminUser>();
}

export function getUserByEmail(email: string, db: TenantDb = tenantDb()): Promise<AdminUser | null> {
  return db
    .prepare(`SELECT ${COLUMNS} FROM admin_users WHERE tenant_id = :tenant AND email = ?1`)
    .bind(email.trim().toLowerCase())
    .first<AdminUser>();
}

export async function listUsers(db: TenantDb = tenantDb()): Promise<AdminUser[]> {
  const { results } = await db
    .prepare(`SELECT ${COLUMNS} FROM admin_users WHERE tenant_id = :tenant ORDER BY created_at, id`)
    .all<AdminUser>();
  return results ?? [];
}

/** How many active owners exist: the last one cannot be disabled or demoted. */
export async function countActiveOwners(db: TenantDb = tenantDb()): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS n FROM admin_users WHERE tenant_id = :tenant AND role = 'owner' AND status = 'active'")
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/**
 * Accept an invite: create the user or, for a re-invite, reactivate it with the invited role. The credential
 * version is bumped so any older session for that address stops working. The first owner also clears the retired
 * password hash (it was never read again), which ends the "needs a reset" state.
 */
export async function acceptInvite(email: string, role: Role, db: TenantDb = tenantDb()): Promise<AdminUser> {
  const addr = email.trim().toLowerCase();
  const stmts = [
    db
      .prepare(
        `INSERT INTO admin_users (tenant_id, email, role) VALUES (:tenant, ?1, ?2)
         ON CONFLICT(tenant_id, email) DO UPDATE SET role = excluded.role, status = 'active',
           credential_version = credential_version + 1`,
      )
      .bind(addr, role),
  ];
  if (role === 'owner') {
    stmts.push(
      db.prepare("DELETE FROM settings WHERE tenant_id = :tenant AND key IN ('admin_password_hash', 'admin_legacy_reset')"),
    );
  }
  await db.batch(stmts);
  return (await getUserByEmail(addr, db))!;
}

export async function touchLogin(id: number, db: TenantDb = tenantDb()): Promise<void> {
  await db
    .prepare("UPDATE admin_users SET last_login_at = datetime('now') WHERE tenant_id = :tenant AND id = ?1")
    .bind(id)
    .run();
}

/** Change a role or status. Bumps credential_version so the user's existing sessions end. */
export async function updateUser(
  id: number,
  change: { role?: Role; status?: 'active' | 'disabled' },
  db: TenantDb = tenantDb(),
): Promise<void> {
  await db
    .prepare(
      `UPDATE admin_users SET role = COALESCE(?2, role), status = COALESCE(?3, status),
         credential_version = credential_version + 1 WHERE tenant_id = :tenant AND id = ?1`,
    )
    .bind(id, change.role ?? null, change.status ?? null)
    .run();
}

/** End every session this user holds (sign out everywhere). */
export async function bumpCredentialVersion(id: number, db: TenantDb = tenantDb()): Promise<void> {
  await db
    .prepare('UPDATE admin_users SET credential_version = credential_version + 1 WHERE tenant_id = :tenant AND id = ?1')
    .bind(id)
    .run();
}

/** True while the store still carries a retired password hash and has no owner yet. */
export async function legacyResetPending(db: TenantDb = tenantDb()): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT (SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'admin_legacy_reset') AS flag,
              (SELECT COUNT(*) FROM admin_users WHERE tenant_id = :tenant AND role = 'owner') AS owners`,
    )
    .first<{ flag: string | null; owners: number }>();
  return !!row?.flag && row.owners === 0;
}
