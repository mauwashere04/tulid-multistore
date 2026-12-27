import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { openPoolDb } from '../../../../test/helpers/pool-db';
import { TenantDb } from '../../tenant/tenantDb';

// Settings > Suppliers POST over a real pooled D1 and the real vault; only the request-scoped tenant and the audit
// trail are stubbed, and EPROLO is a mocked fetch.
const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../tenant/context', () => ({
  tenantDb: () => state.db,
  currentTenant: () => ({ slug: 'alpha' }),
}));
vi.mock('../../auth/audit', () => ({ audit: async () => {} }));

const { handleSupplierSettingsPost } = await import('./settingsPost');
const { getSecret } = await import('../../secrets/store');
const { getSetting } = await import('../../settings/db');
const { loadEproloSettings, hasEproloLiveKeys } = await import('./runtime');
const { eproloStatus } = await import('./mode');

let pool: { d1: D1Database; dispose(): Promise<void> };
let db: TenantDb;

function post(fields: Record<string, string>) {
  const cookies = new Map<string, string>();
  return {
    cookies,
    ctx: {
      request: new Request('https://shop.example/app/settings/suppliers', {
        method: 'POST',
        body: new URLSearchParams(fields),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
      cookies: {
        get: (name: string) => (cookies.has(name) ? { value: cookies.get(name) ?? '' } : undefined),
        set: (name: string, value: string) => void cookies.set(name, value),
        delete: (name: string) => void cookies.delete(name),
      },
      redirect: (path: string, status = 302) => new Response(null, { status, headers: { location: path } }),
      locals: { admin: null },
    },
  };
}

async function badge() {
  return eproloStatus(await loadEproloSettings(db), await hasEproloLiveKeys(db)).badge;
}

beforeAll(async () => {
  pool = await openPoolDb();
  db = new TenantDb(pool.d1, 'alpha');
  state.db = db;
}, 120_000);

beforeEach(() => {
  env.SECRETS_KEK = 'unit-test-kek';
});

afterAll(async () => {
  delete env.SECRETS_KEK;
  await pool?.dispose();
});

describe('Settings > Suppliers', () => {
  it('saves sandbox mode and shows the Sandbox badge', async () => {
    const { ctx, cookies } = post({ _action: 'save_eprolo', eprolo_mode: 'sandbox', eprolo_enabled: '1', eprolo_auto_push: '1' });
    const res = await handleSupplierSettingsPost(ctx);
    expect(res).toBeInstanceOf(Response);
    expect((res as Response).status).toBe(303);
    expect(cookies.get('flash')).toBe('EPROLO settings saved.');
    expect(await loadEproloSettings(db)).toMatchObject({ enabled: true, autoPush: true, mode: 'sandbox' });
    expect(await badge()).toBe('Sandbox');
  });

  it('refuses Live without keys, keeps EPROLO off, and shows Not connected', async () => {
    const { ctx } = post({ _action: 'save_eprolo', eprolo_mode: 'live', eprolo_enabled: '1' });
    const res = await handleSupplierSettingsPost(ctx);
    expect(res).not.toBeInstanceOf(Response);
    expect((res as { validationError: string }).validationError).toBe(
      'Add your EPROLO API key and secret before turning on Live mode.',
    );
    expect((await loadEproloSettings(db)).enabled).toBe(false);
    expect(await badge()).toBe('Not connected');
  });

  it('stores the keys encrypted (never as plain text) and goes Live', async () => {
    const { ctx } = post({
      _action: 'save_eprolo',
      eprolo_mode: 'live',
      eprolo_enabled: '1',
      'secret:eprolo_api_key': 'live-key-123',
      'secret:eprolo_api_secret': 'live-secret-456',
    });
    expect(await handleSupplierSettingsPost(ctx)).toBeInstanceOf(Response);
    const raw = await getSetting(db, 'enc:eprolo_api_key');
    expect(raw).toBeTruthy();
    expect(raw).not.toContain('live-key-123');
    expect(await getSecret(db, 'eprolo_api_key')).toBe('live-key-123');
    expect(await getSecret(db, 'eprolo_api_secret')).toBe('live-secret-456');
    expect(await badge()).toBe('Live');
  });

  it('clears a key when asked', async () => {
    const { ctx } = post({ _action: 'save_eprolo', eprolo_mode: 'live', 'clear:eprolo_api_secret': '1' });
    await handleSupplierSettingsPost(ctx);
    expect(await getSecret(db, 'eprolo_api_secret')).toBeNull();
    expect(await badge()).toBe('Not connected');
  });

  it('Test connection signs with the sandbox keys and reports the category count', async () => {
    await handleSupplierSettingsPost(post({ _action: 'save_eprolo', eprolo_mode: 'sandbox', eprolo_enabled: '1' }).ctx);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ code: '0', msg: 'ok', data: { list: [{ id: 1, name: 'A' }] } })));
    const { ctx, cookies } = post({ _action: 'eprolo_test' });
    const res = await handleSupplierSettingsPost(ctx, { fetch: (i, init) => fetchMock(i, init) });
    expect(res).toBeInstanceOf(Response);
    expect(cookies.get('flash')).toContain('1 product categories');
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('apiKey')).toBe('TEST_8888888_Key');
  });

  it('Test connection shows EPROLO’s error in the persistent form errors', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ code: '1003', msg: 'sign error', data: null })));
    const res = await handleSupplierSettingsPost(post({ _action: 'eprolo_test' }).ctx, { fetch: (i, init) => fetchMock(i, init) });
    expect((res as { validationError: string }).validationError).toBe('EPROLO connection failed: EPROLO error 1003: sign error');
  });

  it('registers the webhook with a stored sign key, then re-registers with the same key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ code: '0', msg: 'ok', data: null })));
    const url = 'https://shop.example/hooks/eprolo';
    const options = { fetch: (i: string, init?: RequestInit) => fetchMock(i, init), webhookUrl: () => url };
    expect(await handleSupplierSettingsPost(post({ _action: 'eprolo_register_webhook' }).ctx, options)).toBeInstanceOf(Response);
    const signKey = await getSecret(db, 'eprolo_webhook_sign_key');
    expect(signKey).toMatch(/^[0-9a-f]{32}$/);
    const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(sent).toEqual({ url, sign_key: signKey, type: 0 });
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/add_shop_webhook.html');
    expect(await getSetting(db, 'eprolo_webhook_url')).toBe(url);

    await handleSupplierSettingsPost(post({ _action: 'eprolo_register_webhook' }).ctx, options);
    expect(await getSecret(db, 'eprolo_webhook_sign_key')).toBe(signKey);
  });

  it('refuses to register the webhook without the vault', async () => {
    delete env.SECRETS_KEK;
    const res = await handleSupplierSettingsPost(post({ _action: 'eprolo_register_webhook' }).ctx, {
      fetch: vi.fn<typeof fetch>(),
      webhookUrl: () => 'https://shop.example/hooks/eprolo',
    });
    expect((res as { validationError: string }).validationError).toContain('SECRETS_KEK');
  });
});
