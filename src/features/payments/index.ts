import { env } from 'cloudflare:workers';
import { tenantDb } from '../tenant/context';
import type { PaymentProvider } from './provider';
import type { StoreSettings } from '../settings/db';
import { getStoreSettings } from '../settings/db';
import { createStripeProvider } from './stripe';
import { createLightningProvider } from './lightning-provider';
import { getLightningBackend } from './lightning';
import { createOpenNodeProvider } from './opennode';
import { createDemoProvider } from './demo';
import { getSecret, vaultReady } from '../secrets/store';
import { getSetting } from '../settings/db';
import { createTestRailProvider } from './testRailProvider';
import { isTestPaymentRail, TEST_PAYMENT_RAILS } from './testRails';
import { readPaymongoKeys } from './paymongo';
import { parseTransferAccounts } from './transfer';

export type { PaymentProvider } from './provider';
export {
  STRIPE_CHECKOUT_TTL_SECONDS,
  OPENNODE_CHECKOUT_TTL_SECONDS,
  RESERVATION_EXPIRY_GRACE_SECONDS,
} from './provider';
export { DEMO_CHECKOUT_TTL_SECONDS } from './demo';

// 'demo' is a first-class method — a simulated checkout (records a real, demo-tagged order). Upstream always offers
// it; here it needs ENABLE_DEMO_RAIL=1 (see demoRailEnabled). The real rails work only when configured.
export type PaymentMethod = 'stripe' | 'lightning' | 'opennode' | 'demo' | 'paypal' | 'gcash' | 'bank' | 'paymongo' | 'xendit' | 'cod' | 'transfer';
const ALL_METHODS: PaymentMethod[] = ['stripe', 'lightning', 'opennode'];
// The buttons always presented at checkout. Each real rail works if configured,
// else its button leads to setup instructions; demo always works.
const OFFERED: PaymentMethod[] = ['stripe', 'lightning', 'demo'];

export function isPaymentMethod(value: string): value is PaymentMethod {
  return value === 'stripe' || value === 'lightning' || value === 'opennode' || value === 'demo' || isTestPaymentRail(value);
}

/**
 * Whether a method can actually process a payment right now. Real rails need their
 * keys (and Lightning its node URL) — all configured in the admin dashboard and
 * read from the runtime settings overlay (`Astro.locals.settings` /
 * getStoreSettings). Sync (no decryption) so it's cheap per render — the actual key
 * is only decrypted in getPaymentProvider. Demo always works.
 */
export function isMethodAvailable(
  method: PaymentMethod,
  settings: StoreSettings,
  vault = vaultReady(),
): boolean {
  const has = (name: string) => vault && settings.configuredSecrets.includes(name);
  switch (method) {
    case 'stripe':
      return has('stripe_secret_key') && has('stripe_webhook_secret');
    case 'opennode':
      return has('opennode_api_key');
    case 'lightning':
      return settings.lightningBackend === 'lnbits'
        ? !!settings.lnbitsUrl && has('lnbits_api_key')
        : !!settings.phoenixdUrl && has('phoenixd_password');
    case 'demo':
      return demoRailEnabled();
    case 'cod':
      return settings.codEnabled === true;
    case 'transfer':
      return settings.transferEnabled === true && parseTransferAccounts(settings.transferAccounts).length > 0;
    default:
      return isTestPaymentRail(method) && settings.paymentTestMode && settings.enabledPaymentRails.includes(method);
  }
}

/**
 * The demo rail records real, demo-tagged orders and reserves stock without taking money. Upstream offers it on
 * every store ("demo always works"). In the multi-tenant build it is OFF unless the dev flag ENABLE_DEMO_RAIL=1 is
 * set (gitignored .dev.vars), so a deployed store cannot be filled with fake orders. Real rails are unaffected.
 */
export function demoRailEnabled(): boolean {
  return (env as unknown as { ENABLE_DEMO_RAIL?: string }).ENABLE_DEMO_RAIL === '1';
}

/** True when a real rail or an enabled test rail can take a payment (demo doesn't count). */
export function hasRealMethod(settings: StoreSettings, vault = vaultReady()): boolean {
  if (settings.codEnabled === true) return true;
  if (settings.transferEnabled === true && parseTransferAccounts(settings.transferAccounts).length > 0) return true;
  if (ALL_METHODS.some((m) => isMethodAvailable(m, settings, vault))) return true;
  return TEST_PAYMENT_RAILS.some((m) => isMethodAvailable(m, settings, vault));
}

/** No real rail configured: only the demo method can take a payment. */
export function paymentsInDemoMode(settings: StoreSettings, vault = vaultReady()): boolean {
  return !hasRealMethod(settings, vault);
}

/** The store's default rail (Settings → Payments; default 'stripe'). */
export function defaultMethod(settings: StoreSettings): PaymentMethod {
  return settings.paymentProvider;
}

/**
 * Methods a buyer/agent can actually pay with right now — the configured real
 * rails plus demo, minus any the admin has disabled at runtime. Used by the agent
 * checkout + discovery, so callers are never handed a method that isn't wired up
 * (or has been switched off). May be EMPTY (admin disabled everything) — callers
 * hide checkout rather than falling back to a method nobody enabled.
 */
export function enabledMethods(
  settings: StoreSettings,
  vault = vaultReady(),
): PaymentMethod[] {
  const off = new Set(settings.disabledPaymentMethods);
  const def = defaultMethod(settings);
  const orderedReal =
    def === 'demo' ? ALL_METHODS : [def, ...ALL_METHODS.filter((m) => m !== def)];
  const real = orderedReal
    .filter((m): m is Exclude<PaymentMethod, 'demo'> => m !== 'demo')
    .filter((m) => isMethodAvailable(m, settings, vault))
    .filter((m) => !off.has(m));
  const testRails = TEST_PAYMENT_RAILS.filter(
    (m) => isMethodAvailable(m, settings, vault) && !off.has(m),
  );
  const manual = [
    ...(settings.codEnabled === true && !off.has('cod') ? ['cod' as const] : []),
    ...(settings.transferEnabled === true && !off.has('transfer') && parseTransferAccounts(settings.transferAccounts).length > 0 ? ['transfer' as const] : []),
  ];
  const withCod = [...real, ...manual];
  const withTest = [...withCod, ...testRails];
  if (off.has('demo') || !demoRailEnabled()) return withTest;
  return def === 'demo' ? ['demo', ...withTest] : [...withTest, 'demo'];
}

/**
 * Methods the checkout UI shows as buttons — Card, Lightning, Demo (plus any
 * other configured rail, e.g. OpenNode), minus any the admin disabled. Unlike
 * enabledMethods, this keeps UNconfigured-but-not-disabled real rails so they can
 * render a "set this up" link. May be EMPTY when the admin disables everything —
 * the cart/product pages then hide checkout entirely.
 */
export function offeredMethods(
  settings: StoreSettings,
  vault = vaultReady(),
): PaymentMethod[] {
  const off = new Set(settings.disabledPaymentMethods);
  const extra = ALL_METHODS.filter(
    (m) => !OFFERED.includes(m) && isMethodAvailable(m, settings, vault),
  );
  const testRails = TEST_PAYMENT_RAILS.filter((m) => isMethodAvailable(m, settings, vault) && !off.has(m));
  const cod = settings.codEnabled === true ? ['cod' as const] : [];
  const transfer = settings.transferEnabled === true && parseTransferAccounts(settings.transferAccounts).length > 0 ? ['transfer' as const] : [];
  return (['stripe', 'lightning', ...extra, ...testRails, ...cod, ...transfer, 'demo'] as PaymentMethod[])
    .filter((m) => !off.has(m))
    .filter((m) => m !== 'demo' || demoRailEnabled());
}

/**
 * Build a concrete payment provider. `method` selects the rail; omitted → the
 * store default. Keys/URLs are resolved from the admin config (D1 settings + the
 * encrypted vault). Real methods fail closed when their secrets cannot be
 * decrypted; only an explicit `demo` selection constructs the simulator. The
 * checkout + webhook + refund routes are the only callers.
 */
export async function getPaymentProvider(method?: PaymentMethod): Promise<PaymentProvider> {
  const settings = await getStoreSettings(tenantDb());
  const m = method ?? settings.paymentProvider;
  if (m === 'demo') {
    if (!demoRailEnabled()) throw new Error('The demo payment rail is disabled on this server.');
    return createDemoProvider(tenantDb());
  }
  switch (m) {
    case 'paypal':
    case 'gcash':
    case 'bank':
    case 'paymongo':
    case 'xendit': {
      if (!settings.paymentTestMode || !settings.enabledPaymentRails.includes(m)) {
        throw new Error(`${m} is not enabled for this store.`);
      }
      if (m === 'paymongo') {
        readPaymongoKeys(env as unknown as { PAYMONGO_SECRET_KEY?: string; PAYMONGO_PUBLIC_KEY?: string; PAYMONGO_WEBHOOK_SECRET?: string });
      }
      const secret = await getSetting(tenantDb(), 'test_payment_secret');
      if (!secret) throw new Error('Test payment secret is not set.');
      return createTestRailProvider(tenantDb(), m, secret);
    }
    case 'lightning':
      // Self-hosted Lightning (phoenixd / LNbits) behind a self-rendered pay page.
      return createLightningProvider(tenantDb(), await getLightningBackend());
    case 'opennode': {
      const key = await getSecret(tenantDb(), 'opennode_api_key');
      if (!key) throw new Error('OpenNode is not configured.');
      return createOpenNodeProvider(tenantDb(), key, settings.opennodeApiUrl ?? undefined);
    }
    case 'cod':
      throw new Error('Cash on delivery is recorded on the store. It does not use a payment provider.');
    case 'transfer':
      throw new Error('Bank transfer is recorded on the store. It does not use a payment provider.');
    case 'stripe':
    default: {
      const secretKey = await getSecret(tenantDb(), 'stripe_secret_key');
      const webhookSecret = await getSecret(tenantDb(), 'stripe_webhook_secret');
      if (!secretKey || !webhookSecret) throw new Error('Stripe is not fully configured.');
      return createStripeProvider(secretKey, webhookSecret);
    }
  }
}
