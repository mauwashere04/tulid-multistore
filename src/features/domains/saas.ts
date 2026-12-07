import { validateHostname } from '../../config/slugs';
import { mapCfStatus, type DomainStatus } from './model';

const BASE = 'https://api.cloudflare.com/client/v4';
const ZONE_ID = /^[a-f0-9]{32}$/;

export interface SaasEnv {
  SAAS_ZONE_ID?: string;
  SAAS_CNAME_TARGET?: string;
  CF_SAAS_API_TOKEN?: string;
}

export type SaasConfig =
  | { ok: true; zoneId: string; cnameTarget: string; token: string }
  | { ok: false; missing: string[] };

export interface SaasFields {
  id: string;
  hostname: string;
  cfStatus: string | null;
  sslStatus: string | null;
  verificationTxtName: string | null;
  verificationTxtValue: string | null;
  sslTxtName: string | null;
  sslTxtValue: string | null;
  lastError: string | null;
  mapped: DomainStatus;
}

export interface SaasFail {
  ok: false;
  message: string;
  httpStatus: number | 'timeout' | 'network';
}

export type SaasResult = ({ ok: true } & SaasFields) | SaasFail;

/** Which of the three settings are missing or invalid. Names only, never values. */
export function saasConfig(env: SaasEnv): SaasConfig {
  const missing: string[] = [];
  const zoneId = env.SAAS_ZONE_ID?.trim() ?? '';
  const cnameTarget = env.SAAS_CNAME_TARGET?.trim() ?? '';
  const token = env.CF_SAAS_API_TOKEN?.trim() ?? '';
  if (!ZONE_ID.test(zoneId)) missing.push('SAAS_ZONE_ID');
  if (!cnameTarget || validateHostname(cnameTarget)) missing.push('SAAS_CNAME_TARGET');
  if (!token) missing.push('CF_SAAS_API_TOKEN');
  if (missing.length > 0) return { ok: false, missing };
  return { ok: true, zoneId, cnameTarget, token };
}

/** Drop the token and zone id if a Cloudflare message echoes them. Never log either. */
export function safeSaasText(text: string, secret: { token?: string; zoneId?: string }): string {
  let out = text.replace(/\s+/g, ' ').trim();
  for (const value of [secret.token, secret.zoneId]) {
    if (value && value.length >= 8) out = out.split(value).join('hidden');
  }
  return out.slice(0, 200);
}

function capMessage(text: string, secret: { token?: string; zoneId?: string }): string {
  return safeSaasText(text, secret).slice(0, 200);
}

function logFailure(hostname: string, status: number | string): void {
  console.error(JSON.stringify({ event: 'domain_saas_error', hostname, status }));
}

function firstMessage(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return firstMessage(value[0]);
  if (typeof value === 'object' && value && 'message' in value) return String((value as { message?: unknown }).message ?? '');
  return '';
}

function mapResult(result: unknown, fallbackHost: string): SaasFields {
  const row = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  const ssl = row.ssl && typeof row.ssl === 'object' ? (row.ssl as Record<string, unknown>) : {};
  const ownership = row.ownership_verification && typeof row.ownership_verification === 'object'
    ? (row.ownership_verification as Record<string, unknown>)
    : {};
  const records = Array.isArray(ssl.validation_records) ? ssl.validation_records : [];
  const first = records[0] && typeof records[0] === 'object' ? (records[0] as Record<string, unknown>) : {};
  const id = typeof row.id === 'string' ? row.id : '';
  const cfStatus = typeof row.status === 'string' ? row.status : null;
  const sslStatus = typeof ssl.status === 'string' ? ssl.status : null;
  const verifyError = firstMessage(row.verification_errors);
  const sslError = firstMessage(ssl.validation_errors);
  const lastError = capMessage(verifyError || sslError, {});
  return {
    id,
    hostname: typeof row.hostname === 'string' ? row.hostname : fallbackHost,
    cfStatus,
    sslStatus,
    verificationTxtName: typeof ownership.name === 'string' ? ownership.name : null,
    verificationTxtValue: typeof ownership.value === 'string' ? ownership.value : null,
    sslTxtName: typeof first.txt_name === 'string' ? first.txt_name : null,
    sslTxtValue: typeof first.txt_value === 'string' ? first.txt_value : null,
    lastError: lastError || null,
    mapped: mapCfStatus(cfStatus, sslStatus, id.length > 0),
  };
}

function createBody(hostname: string): string {
  return JSON.stringify({
    hostname,
    ssl: { method: 'txt', type: 'dv', settings: { min_tls_version: '1.2' } },
  });
}

async function call(
  cfg: Extract<SaasConfig, { ok: true }>,
  hostname: string,
  path: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  fetchFn: typeof fetch,
  body?: string,
): Promise<SaasResult> {
  const secret = { token: cfg.token, zoneId: cfg.zoneId };
  try {
    const response = await fetchFn(`${BASE}${path}`, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        authorization: `Bearer ${cfg.token}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body,
    });
    if (response.status === 401 || response.status === 403) {
      logFailure(hostname, response.status);
      return {
        ok: false,
        message: "The platform's Cloudflare token was rejected. Tell your developer.",
        httpStatus: response.status,
      };
    }
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok || parsed.success === false) {
      logFailure(hostname, response.status);
      const detail = firstMessage(parsed.errors) || `HTTP ${response.status}`;
      return {
        ok: false,
        message: capMessage(`Cloudflare refused this hostname: ${detail}`, secret),
        httpStatus: response.status,
      };
    }
    return { ok: true, ...mapResult(parsed.result, hostname) };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const timeout = name === 'TimeoutError' || name === 'AbortError';
    logFailure(hostname, timeout ? 'timeout' : 'network');
    return {
      ok: false,
      message: 'Cloudflare did not answer. Try again in a minute.',
      httpStatus: timeout ? 'timeout' : 'network',
    };
  }
}

export function createCustomHostname(cfg: Extract<SaasConfig, { ok: true }>, hostname: string, fetchFn: typeof fetch): Promise<SaasResult> {
  return call(cfg, hostname, `/zones/${cfg.zoneId}/custom_hostnames`, 'POST', fetchFn, createBody(hostname));
}

export function getCustomHostname(
  cfg: Extract<SaasConfig, { ok: true }>,
  id: string,
  hostname: string,
  fetchFn: typeof fetch,
): Promise<SaasResult> {
  return call(cfg, hostname, `/zones/${cfg.zoneId}/custom_hostnames/${id}`, 'GET', fetchFn);
}

export function recheckCustomHostname(
  cfg: Extract<SaasConfig, { ok: true }>,
  id: string,
  hostname: string,
  fetchFn: typeof fetch,
): Promise<SaasResult> {
  return call(cfg, hostname, `/zones/${cfg.zoneId}/custom_hostnames/${id}`, 'PATCH', fetchFn, createBody(hostname));
}

export function deleteCustomHostname(
  cfg: Extract<SaasConfig, { ok: true }>,
  id: string,
  hostname: string,
  fetchFn: typeof fetch,
): Promise<SaasResult> {
  return call(cfg, hostname, `/zones/${cfg.zoneId}/custom_hostnames/${id}`, 'DELETE', fetchFn);
}
