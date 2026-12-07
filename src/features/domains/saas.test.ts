import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCustomHostname,
  deleteCustomHostname,
  getCustomHostname,
  recheckCustomHostname,
  saasConfig,
} from './saas';

const zone = 'ab'.repeat(16);
const token = 'super-secret-token';
const cfg = saasConfig({ SAAS_ZONE_ID: zone, SAAS_CNAME_TARGET: 'stores.example.com', CF_SAAS_API_TOKEN: token });
if (!cfg.ok) throw new Error('fixture config should be valid');
const ready = cfg;

const BODY = JSON.stringify({
  hostname: 'shop.example.com',
  ssl: { method: 'txt', type: 'dv', settings: { min_tls_version: '1.2' } },
});

function result(extra: Record<string, unknown> = {}) {
  return {
    id: 'cf-host-1',
    hostname: 'shop.example.com',
    status: 'pending',
    ownership_verification: { type: 'txt', name: '_cf-custom-hostname.shop.example.com', value: 'own-value' },
    ssl: {
      status: 'pending_validation',
      validation_records: [{ txt_name: '_acme-challenge.shop.example.com', txt_value: 'acme-value', status: 'pending' }],
    },
    ...extra,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('saas client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls create, get, recheck and delete with the documented path and body', async () => {
    const seen: { url: string; method: string; body: string | undefined; auth: string }[] = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({
        url: String(input),
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : undefined,
        auth: headers.get('authorization') ?? '',
      });
      return json({ success: true, result: result() });
    };
    const created = await createCustomHostname(ready, 'shop.example.com', fetchFn);
    const got = await getCustomHostname(ready, 'cf-host-1', 'shop.example.com', fetchFn);
    const patched = await recheckCustomHostname(ready, 'cf-host-1', 'shop.example.com', fetchFn);
    const removed = await deleteCustomHostname(ready, 'cf-host-1', 'shop.example.com', fetchFn);
    expect(created.ok && got.ok && patched.ok && removed.ok).toBe(true);
    expect(seen.map((call) => call.method)).toEqual(['POST', 'GET', 'PATCH', 'DELETE']);
    expect(seen[0].url).toBe(`https://api.cloudflare.com/client/v4/zones/${zone}/custom_hostnames`);
    expect(seen[0].body).toBe(BODY);
    expect(seen[1].url).toBe(`https://api.cloudflare.com/client/v4/zones/${zone}/custom_hostnames/cf-host-1`);
    expect(seen[2].body).toBe(BODY);
    expect(seen[0].auth).toBe(`Bearer ${token}`);
    if (!created.ok) return;
    expect(created.verificationTxtValue).toBe('own-value');
    expect(created.sslTxtValue).toBe('acme-value');
    expect(created.mapped).toBe('verifying');
  });

  it('accepts a missing result shape', async () => {
    const fetchFn: typeof fetch = async () => json({ success: true, result: null });
    const created = await createCustomHostname(ready, 'shop.example.com', fetchFn);
    expect(created.ok).toBe(true);
    if (created.ok) expect(created.mapped).toBe('pending');
  });

  it('hides the token and zone id on every failure', async () => {
    const logs: string[] = [];
    vi.spyOn(console, 'error').mockImplementation((line) => {
      logs.push(String(line));
    });
    const refused: typeof fetch = async () =>
      json({ success: false, errors: [{ code: 1, message: `nope ${token} zone ${zone}` }] }, 400);
    const denied: typeof fetch = async () => new Response('no', { status: 403 });
    const timedOut: typeof fetch = async () => {
      throw new DOMException('The operation was aborted', 'TimeoutError');
    };
    const bad = await createCustomHostname(ready, 'shop.example.com', refused);
    const auth = await getCustomHostname(ready, 'cf-host-1', 'shop.example.com', denied);
    const timeout = await deleteCustomHostname(ready, 'cf-host-1', 'shop.example.com', timedOut);
    const messages = [bad, auth, timeout].map((item) => (item.ok ? '' : item.message)).join('\n');
    const blob = messages + logs.join('\n');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message.startsWith('Cloudflare refused this hostname:')).toBe(true);
    if (!auth.ok) expect(auth.message).toBe("The platform's Cloudflare token was rejected. Tell your developer.");
    if (!timeout.ok) expect(timeout.message).toBe('Cloudflare did not answer. Try again in a minute.');
    expect(blob).not.toContain(token);
    expect(blob).not.toContain(zone);
    expect(logs.some((line) => line.includes('domain_saas_error'))).toBe(true);
  });
});

describe('saasConfig', () => {
  it('returns names only when a value is missing or invalid', () => {
    const missing = saasConfig({});
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.missing).toEqual(['SAAS_ZONE_ID', 'SAAS_CNAME_TARGET', 'CF_SAAS_API_TOKEN']);
    const partial = saasConfig({ SAAS_ZONE_ID: 'ZZ', CF_SAAS_API_TOKEN: 'x' });
    expect(partial.ok).toBe(false);
    if (!partial.ok) {
      expect(partial.missing).toContain('SAAS_ZONE_ID');
      expect(JSON.stringify(partial)).not.toContain('ZZ');
    }
  });
});
