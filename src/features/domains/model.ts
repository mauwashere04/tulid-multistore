import { normalizeHostnameInput, validateHostname } from '../../config/slugs';
import { platformHostConflict } from '../tenant/provision';

export const MAX_SELF_SERVE_PER_STORE = 3;
export const PENDING_TTL_DAYS = 7;

export type DomainMode = 'developer' | 'self_serve';
export type DomainStatus = 'pending' | 'verifying' | 'active' | 'error';

const CF_ERROR = new Set([
  'blocked',
  'validation_timed_out',
  'issuance_timed_out',
  'deployment_timed_out',
  'deleted',
  'test_failed',
  'expired',
]);

/** Map a Cloudflare custom hostname to a domain row status. A row with no Cloudflare id is still pending. */
export function mapCfStatus(
  cfStatus: string | null | undefined,
  sslStatus: string | null | undefined,
  hasCfId: boolean,
): DomainStatus {
  if (!hasCfId) return 'pending';
  if (cfStatus === 'active' && sslStatus === 'active') return 'active';
  if (CF_ERROR.has(cfStatus ?? '') || CF_ERROR.has(sslStatus ?? '')) return 'error';
  return 'verifying';
}

export function statusLabel(status: DomainStatus): string {
  if (status === 'pending') return 'Pending';
  if (status === 'verifying') return 'Verifying';
  if (status === 'active') return 'Active';
  return 'Error';
}

export function modeLabel(mode: DomainMode): string {
  return mode === 'self_serve' ? 'Owner self-serve' : 'Cloudflare (developer)';
}

function isIpAddress(hostname: string): boolean {
  if (hostname.includes(':')) return true;
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255);
}

/**
 * Hostname rules for both modes, on top of normalizeHostnameInput and validateHostname.
 * `dev` defaults to import.meta.env.DEV so tests can force the production rule.
 */
export function domainHostnameError(
  raw: string,
  opts: { cnameTarget?: string; dev?: boolean } = {},
): string | null {
  const hostname = normalizeHostnameInput(raw);
  const basic = validateHostname(hostname);
  if (basic) return basic;
  if (!hostname.includes('.')) return 'Domain: use a hostname with a dot, such as shop.example.com.';
  if (isIpAddress(hostname)) return 'Domain: an IP address cannot be a store domain.';
  if (hostname === 'workers.dev' || hostname.endsWith('.workers.dev')) {
    return 'Domain: a workers.dev hostname belongs to the platform, not a store.';
  }
  const dev = opts.dev ?? import.meta.env.DEV;
  if (hostname.endsWith('.localhost') && !dev) return 'Domain: localhost names are only for development.';
  const reserved = platformHostConflict(hostname);
  if (reserved) return reserved;
  const target = normalizeHostnameInput(opts.cnameTarget ?? '');
  if (target && hostname === target) return 'Domain: that hostname is the platform CNAME target, not a store domain.';
  return null;
}

export function sqlTime(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

export function olderThan(checkedAt: string | null, seconds: number, now = Date.now()): boolean {
  if (!checkedAt) return true;
  const parsed = Date.parse(checkedAt.includes('T') ? checkedAt : `${checkedAt.replace(' ', 'T')}Z`);
  if (Number.isNaN(parsed)) return true;
  return now - parsed > seconds * 1000;
}
