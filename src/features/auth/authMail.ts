import type { EmailProvider } from '../email/provider';
import { tryCurrentTenant } from '../tenant/context';

export interface AuthMailDeps {
  inTenant(): boolean;
  store(): Promise<EmailProvider | null>;
  platform(): Promise<EmailProvider | null>;
}

/**
 * Which account sends a sign-in code. Outside a store (the operator console, and /app on the platform host)
 * the store provider cannot run: tenantDb() throws. Those mails use the platform account and never touch the store.
 */
export async function authMailer(
  audience: 'operator' | 'admin' | 'customer',
  deps: AuthMailDeps = defaultAuthMailDeps,
): Promise<{ provider: EmailProvider | null; scope: 'store' | 'platform' | 'platform-fallback' }> {
  if (!deps.inTenant()) return { provider: await deps.platform(), scope: 'platform' };
  const store = await deps.store().catch(() => null);
  if (store) return { provider: store, scope: 'store' };
  if (audience === 'admin') return { provider: await deps.platform(), scope: 'platform-fallback' };
  return { provider: null, scope: 'store' };
}

export const defaultAuthMailDeps: AuthMailDeps = {
  inTenant: () => tryCurrentTenant() !== null,
  store: async () => {
    const { getEmailProvider } = await import('../email');
    return getEmailProvider(undefined, { overflow: 'throw' });
  },
  platform: async () => {
    const { getPlatformEmailProvider } = await import('../email');
    return getPlatformEmailProvider();
  },
};
