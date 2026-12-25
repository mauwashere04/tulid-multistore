import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const state = vi.hoisted(() => ({
  settings: new Map<string, string | null>(),
  resendKey: null as string | null,
  platformReady: false,
}));

vi.mock('../tenant/context', () => ({
  tenantDb: () => ({}),
}));

vi.mock('../auth/audit', () => ({
  audit: async () => undefined,
}));

vi.mock('../cache/purge', () => ({
  purgeCacheTags: async () => undefined,
}));

vi.mock('./db', async (original) => ({
  ...(await original<typeof import('./db')>()),
  setSetting: async (_db: unknown, key: string, value: string | null) => {
    state.settings.set(key, value);
  },
  getStoreSettings: async () => ({ disabledPaymentMethods: [], discountCodes: [] }),
}));

vi.mock('../secrets/store', async (original) => ({
  ...(await original<typeof import('../secrets/store')>()),
  vaultReady: () => true,
  getSecret: async (_db: unknown, name: string) => (name === 'resend_api_key' ? state.resendKey : null),
  setSecret: async () => undefined,
}));

vi.mock('../email', async (original) => ({
  ...(await original<typeof import('../email')>()),
  getPlatformEmailProvider: () => (state.platformReady ? { send: async () => undefined } : null),
  getEmailProvider: async () => null,
}));

const { handleSettingsPost } = await import('./post');

function saveEmailRequest(): Request {
  const body = new FormData();
  body.set('_action', 'save_email');
  body.set('email_enabled', '1');
  body.set('email_provider', 'resend');
  body.set('secret:resend_api_key', '');
  return new Request('https://store.example/app/settings', {
    method: 'POST',
    headers: { 'x-requested-with': 'fetch' },
    body,
  });
}

const cookies = {
  get: () => undefined,
  set: () => undefined,
  delete: () => undefined,
};

describe('save_email with a blank Resend key', () => {
  beforeEach(() => {
    state.settings.clear();
    state.resendKey = null;
    state.platformReady = false;
  });

  it('enables email when platform Brevo is configured', async () => {
    state.platformReady = true;
    const result = await handleSettingsPost(
      {
        request: saveEmailRequest(),
        cookies,
        redirect: (path) => new Response(null, { status: 303, headers: { location: path } }),
        locals: { admin: null },
      },
      '/settings',
    );

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(204);
    expect(state.settings.get('email_enabled')).toBeNull();
    expect(state.settings.get('email_provider')).toBeNull();
  });

  it('keeps the Resend key error when platform Brevo is not configured', async () => {
    const result = await handleSettingsPost(
      {
        request: saveEmailRequest(),
        cookies,
        redirect: (path) => new Response(null, { status: 303, headers: { location: path } }),
        locals: { admin: null },
      },
      '/settings',
    );

    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(400);
    expect(await (result as Response).text()).toBe('Add a Resend API key before enabling email.');
    expect(state.settings.get('email_enabled')).toBe('0');
  });
});

describe('settings email readiness includes platform Brevo', () => {
  it('treats platform Brevo as ready for the Send email checkbox and Send test button', () => {
    const src = readFileSync(new URL('../../pages/app/settings.astro', import.meta.url), 'utf8');
    expect(src).toContain('getPlatformEmailProvider');
    expect(src).toMatch(/platformEmailReady\s*=\s*Boolean\(getPlatformEmailProvider\(\)\)/);
    expect(src).toMatch(/selectedEmailReady[\s\S]*platformEmailReady/);
  });
});
