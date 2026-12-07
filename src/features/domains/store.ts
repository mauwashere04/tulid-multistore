import { platformDb } from '../tenant/context';
import type { PlatformDb } from '../tenant/tenantDb';
import type { DomainMode, DomainStatus } from './model';

export interface DomainRow {
  hostname: string;
  tenant_id: string;
  mode: DomainMode;
  status: DomainStatus;
  verification_txt_name: string | null;
  verification_txt_value: string | null;
  ssl_txt_name: string | null;
  ssl_txt_value: string | null;
  ssl_status: string | null;
  cf_status: string | null;
  cf_custom_hostname_id: string | null;
  last_error: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  checked_at: string | null;
  activated_at: string | null;
}

const COLUMNS = `hostname, tenant_id, mode, status, verification_txt_name, verification_txt_value,
  ssl_txt_name, ssl_txt_value, ssl_status, cf_status, cf_custom_hostname_id, last_error,
  created_by, created_at, updated_at, checked_at, activated_at`;

export interface NewDomain {
  hostname: string;
  tenantId: string;
  mode: DomainMode;
  status: DomainStatus;
  createdBy: string;
  verificationTxtName?: string | null;
  verificationTxtValue?: string | null;
  sslTxtName?: string | null;
  sslTxtValue?: string | null;
  sslStatus?: string | null;
  cfStatus?: string | null;
  cfId?: string | null;
  lastError?: string | null;
  checkedAt?: string | null;
}

export async function getDomain(platform: PlatformDb, hostname: string): Promise<DomainRow | null> {
  return platform.prepare(`SELECT ${COLUMNS} FROM tenant_domains WHERE hostname = ?1`).bind(hostname).first<DomainRow>();
}

export async function listDomains(platform: PlatformDb, tenantId: string): Promise<DomainRow[]> {
  const { results } = await platform
    .prepare(`SELECT ${COLUMNS} FROM tenant_domains WHERE tenant_id = ?1 ORDER BY hostname`)
    .bind(tenantId)
    .all<DomainRow>();
  return results ?? [];
}

export async function listHostnames(
  platform: PlatformDb,
  tenantId: string,
): Promise<{ hostname: string; is_primary: number }[]> {
  const { results } = await platform
    .prepare('SELECT hostname, is_primary FROM tenant_hostnames WHERE tenant_id = ?1 ORDER BY is_primary DESC, hostname')
    .bind(tenantId)
    .all<{ hostname: string; is_primary: number }>();
  return results ?? [];
}

export async function countSelfServe(platform: PlatformDb, tenantId: string): Promise<number> {
  const row = await platform
    .prepare("SELECT COUNT(*) AS n FROM tenant_domains WHERE tenant_id = ?1 AND mode = 'self_serve'")
    .bind(tenantId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function insertDomain(platform: PlatformDb, row: NewDomain): Promise<void> {
  await platform
    .prepare(
      `INSERT INTO tenant_domains (
         hostname, tenant_id, mode, status, verification_txt_name, verification_txt_value,
         ssl_txt_name, ssl_txt_value, ssl_status, cf_status, cf_custom_hostname_id,
         last_error, created_by, checked_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`,
    )
    .bind(
      row.hostname,
      row.tenantId,
      row.mode,
      row.status,
      row.verificationTxtName ?? null,
      row.verificationTxtValue ?? null,
      row.sslTxtName ?? null,
      row.sslTxtValue ?? null,
      row.sslStatus ?? null,
      row.cfStatus ?? null,
      row.cfId ?? null,
      row.lastError ?? null,
      row.createdBy,
      row.checkedAt ?? null,
    )
    .run();
}

export async function updateDomainFromCf(
  platform: PlatformDb,
  hostname: string,
  patch: {
    status: DomainStatus;
    cfStatus: string | null;
    sslStatus: string | null;
    verificationTxtName: string | null;
    verificationTxtValue: string | null;
    sslTxtName: string | null;
    sslTxtValue: string | null;
    lastError: string | null;
    cfId: string | null;
    checkedAt: string;
  },
): Promise<void> {
  await platform
    .prepare(
      `UPDATE tenant_domains SET status = ?1, cf_status = ?2, ssl_status = ?3,
         verification_txt_name = ?4, verification_txt_value = ?5, ssl_txt_name = ?6, ssl_txt_value = ?7,
         last_error = ?8, cf_custom_hostname_id = COALESCE(?9, cf_custom_hostname_id),
         checked_at = ?10, updated_at = datetime('now')
       WHERE hostname = ?11`,
    )
    .bind(
      patch.status,
      patch.cfStatus,
      patch.sslStatus,
      patch.verificationTxtName,
      patch.verificationTxtValue,
      patch.sslTxtName,
      patch.sslTxtValue,
      patch.lastError,
      patch.cfId,
      patch.checkedAt,
      hostname,
    )
    .run();
}

/** One indexed read: self-serve rows still waiting, oldest check first. */
export async function listRefreshing(platform: PlatformDb, limit: number): Promise<DomainRow[]> {
  const { results } = await platform
    .prepare(
      `SELECT ${COLUMNS} FROM tenant_domains
        WHERE mode = 'self_serve' AND status IN ('pending', 'verifying')
        ORDER BY checked_at ASC
        LIMIT ?1`,
    )
    .bind(limit)
    .all<DomainRow>();
  return results ?? [];
}

export async function readStoreAllowed(platform: PlatformDb, tenantId: string): Promise<boolean> {
  const row = await platform
    .prepare('SELECT self_serve_allowed FROM tenant_domain_policy WHERE tenant_id = ?1')
    .bind(tenantId)
    .first<{ self_serve_allowed: number }>();
  if (!row) return true;
  return row.self_serve_allowed === 1;
}

export async function writeStoreAllowed(platform: PlatformDb, tenantId: string, allowed: boolean): Promise<void> {
  await platform
    .prepare('INSERT OR REPLACE INTO tenant_domain_policy (tenant_id, self_serve_allowed) VALUES (?1, ?2)')
    .bind(tenantId, allowed ? 1 : 0)
    .run();
}

export function defaultPlatform(): PlatformDb {
  return platformDb();
}

export interface DomainView {
  hostname: string;
  mode: DomainMode;
  status: DomainStatus;
  legacy: boolean;
  primary: boolean;
  lastError: string | null;
  checkedAt: string | null;
  cfId: string | null;
  verificationTxtName: string | null;
  verificationTxtValue: string | null;
  sslTxtName: string | null;
  sslTxtValue: string | null;
  row: DomainRow | null;
}

export async function domainViews(platform: PlatformDb, tenantId: string): Promise<DomainView[]> {
  const [domains, hosts] = await Promise.all([listDomains(platform, tenantId), listHostnames(platform, tenantId)]);
  const byHost = new Map(domains.map((row) => [row.hostname, row]));
  const seen = new Set<string>();
  const views: DomainView[] = [];
  const push = (hostname: string, primary: boolean, row: DomainRow | null) => {
    seen.add(hostname);
    views.push({
      hostname,
      mode: row?.mode ?? 'developer',
      status: row?.status ?? 'active',
      legacy: !row,
      primary,
      lastError: row?.last_error ?? null,
      checkedAt: row?.checked_at ?? null,
      cfId: row?.cf_custom_hostname_id ?? null,
      verificationTxtName: row?.verification_txt_name ?? null,
      verificationTxtValue: row?.verification_txt_value ?? null,
      sslTxtName: row?.ssl_txt_name ?? null,
      sslTxtValue: row?.ssl_txt_value ?? null,
      row,
    });
  };
  for (const host of hosts) push(host.hostname, host.is_primary === 1, byHost.get(host.hostname) ?? null);
  for (const row of domains) {
    if (!seen.has(row.hostname)) push(row.hostname, false, row);
  }
  return views;
}
