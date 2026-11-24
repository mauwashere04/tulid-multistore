import { describe, expect, it } from 'vitest';
import type { EmailProvider } from '../email/provider';
import { authMailer, defaultAuthMailDeps, type AuthMailDeps } from './authMail';

const provider = (): EmailProvider => ({ send: async () => {} });

describe('authMailer', () => {
  it('uses the platform provider outside a tenant and never calls a store() that throws', async () => {
    const platform = provider();
    let storeCalls = 0;
    const deps: AuthMailDeps = {
      inTenant: () => false,
      store: async () => {
        storeCalls += 1;
        throw new Error('No tenant in scope');
      },
      platform: async () => platform,
    };
    await expect(authMailer('operator', deps)).resolves.toEqual({ provider: platform, scope: 'platform' });
    expect(storeCalls).toBe(0);
  });

  it('uses the store provider inside a tenant and never calls platform()', async () => {
    const store = provider();
    let platformCalls = 0;
    const deps: AuthMailDeps = {
      inTenant: () => true,
      store: async () => store,
      platform: async () => {
        platformCalls += 1;
        return provider();
      },
    };
    await expect(authMailer('admin', deps)).resolves.toEqual({ provider: store, scope: 'store' });
    expect(platformCalls).toBe(0);
  });

  it('returns a null store provider when store() rejects', async () => {
    const deps: AuthMailDeps = {
      inTenant: () => true,
      store: async () => {
        throw new Error('No tenant in scope');
      },
      platform: async () => provider(),
    };
    await expect(authMailer('operator', deps)).resolves.toEqual({ provider: null, scope: 'store' });
  });

  it('returns a null platform provider when platform() returns null', async () => {
    const deps: AuthMailDeps = {
      inTenant: () => false,
      store: async () => provider(),
      platform: async () => null,
    };
    await expect(authMailer('operator', deps)).resolves.toEqual({ provider: null, scope: 'platform' });
  });

  it('defaultAuthMailDeps.inTenant() is false outside runWithTenant', () => {
    expect(defaultAuthMailDeps.inTenant()).toBe(false);
  });

  it('falls back to the platform account for an admin when the store has no provider', async () => {
    const platform = provider();
    const deps: AuthMailDeps = {
      inTenant: () => true,
      store: async () => null,
      platform: async () => platform,
    };
    await expect(authMailer('admin', deps)).resolves.toEqual({ provider: platform, scope: 'platform-fallback' });
  });

  it('does not fall back for a customer, and never asks the platform account', async () => {
    let platformCalls = 0;
    const deps: AuthMailDeps = {
      inTenant: () => true,
      store: async () => null,
      platform: async () => {
        platformCalls += 1;
        return provider();
      },
    };
    await expect(authMailer('customer', deps)).resolves.toEqual({ provider: null, scope: 'store' });
    expect(platformCalls).toBe(0);
  });

  it('falls back for an admin when the store provider throws', async () => {
    const platform = provider();
    const deps: AuthMailDeps = {
      inTenant: () => true,
      store: async () => {
        throw new Error('No tenant in scope');
      },
      platform: async () => platform,
    };
    await expect(authMailer('admin', deps)).resolves.toEqual({ provider: platform, scope: 'platform-fallback' });
  });
});
