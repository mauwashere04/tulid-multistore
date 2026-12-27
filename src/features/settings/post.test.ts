import { beforeEach, describe, expect, it, vi } from 'vitest';

// handleSettingsPost touches D1, the audit trail and the edge cache. Stub those seams so the toggle_payment branch
// runs in plain Node; `cloudflare:workers` is the shared empty-env stub, so ENABLE_DEMO_RAIL is unset here.
const { setPaymentMethodDisabled } = vi.hoisted(() => ({ setPaymentMethodDisabled: vi.fn(async () => {}) }));
vi.mock('../tenant/context', () => ({ tenantDb: () => ({}), platformDb: () => ({}) }));
vi.mock('../auth/audit', () => ({ audit: async () => {} }));
vi.mock('../cache/purge', () => ({ purgeCacheTags: async () => {} }));
vi.mock('./db', () => ({
  getStoreSettings: async () => ({
    configuredSecrets: [],
    disabledPaymentMethods: [],
    lightningBackend: 'phoenixd',
  }),
  getSetting: async () => null,
  setSetting: async () => {},
  setPaymentMethodDisabled,
  setFeatureEnabled: async () => {},
  paypalEnvSetting: () => null,
}));

const { handleSettingsPost, PAYMENT_SETUP_ERRORS } = await import('./post');

function togglePost(method: string, headers: Record<string, string> = {}) {
  const body = new URLSearchParams({ _action: 'toggle_payment', method, disabled: '0' });
  return {
    request: new Request('http://localhost/app/settings/payments', {
      method: 'POST',
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    }),
    cookies: { get: () => undefined, set: () => {}, delete: () => {} },
    redirect: (path: string, status = 302) => new Response(null, { status, headers: { location: path } }),
    locals: { admin: null },
  };
}

describe('toggle_payment', () => {
  beforeEach(() => setPaymentMethodDisabled.mockClear());

  it('explains that demo checkout is off on live deployments when ENABLE_DEMO_RAIL is unset', async () => {
    const result = await handleSettingsPost(togglePost('demo'), '/settings/payments');
    expect(result).not.toBeInstanceOf(Response);
    expect((result as { validationError: string }).validationError).toBe(
      'Demo checkout is disabled on live deployments so stores cannot receive fake orders. Use PayPal Sandbox or ' +
        'Stripe test keys to test checkout (or set ENABLE_DEMO_RAIL=1 in local dev).',
    );
    expect(setPaymentMethodDisabled).not.toHaveBeenCalled();
  });

  it('returns the same message as a 400 body to inline (fetch) saves', async () => {
    const result = await handleSettingsPost(togglePost('demo', { 'X-Requested-With': 'fetch' }), '/settings/payments');
    expect(result).toBeInstanceOf(Response);
    expect((result as Response).status).toBe(400);
    expect(await (result as Response).text()).toBe(PAYMENT_SETUP_ERRORS.demo);
  });

  it.each([
    ['paypal', 'Add the PayPal Client ID and Secret before enabling PayPal.'],
    ['stripe', 'Add both the Stripe secret key and webhook signing secret before enabling Card (Stripe).'],
    ['opennode', 'Add the OpenNode API key before enabling OpenNode.'],
    ['lightning', 'Add your Lightning node URL and API key or password before enabling Lightning.'],
  ])('names what %s is missing', async (method, message) => {
    const result = await handleSettingsPost(togglePost(method), '/settings/payments');
    expect((result as { validationError: string }).validationError).toBe(message);
  });
});
