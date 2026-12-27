import { env } from 'cloudflare:workers';
import { tenantDb } from '../tenant/context';
import { audit } from '../auth/audit';
import type { AdminIdentity } from '../auth/adminSession';
import { setLogoFromMedia } from '../media/db';
import { homeTargetIsValid } from './home';
import { getPageByPublicId } from '../pages/db';
import { getProductByPublicId } from '../products/db';
import { parsePublicId } from '../ids/publicId';
import { getConfig } from '../../config';
import { isMethodAvailable, isPaymentMethod, type PaymentMethod } from '../payments';
import { getStoreSettings, setSetting, setPaymentMethodDisabled, setFeatureEnabled, paypalEnvSetting } from './db';
import { discountCodeFromFields, removeDiscountCode, upsertDiscountCode } from '../discounts/codes';
import { getSecret, setSecret, vaultReady, type SecretName } from '../secrets/store';
import { lightningConfigurationError, semanticSearchAvailable, type RuntimeCapabilities } from './availability';
import { getEmailProvider, getPlatformEmailProvider } from '../email';
import { normalizeTimeZone } from './timeZone';
import { isWeightUnit } from '../shipping/weight';
import { onDemandImageDeliveryAvailable } from '../products/image';
import { CACHE_TAG } from '../cache/tags';
import { purgeCacheTags } from '../cache/purge';
import { adminPath } from '../../config/addressing';
import { validateHeadCode } from '../tracking/headCode';

const SETTINGS_BACK = ['/settings', '/settings/payments', '/settings/currency', '/settings/domain'] as const;

export type SettingsBackPath = (typeof SETTINGS_BACK)[number];

/** Why a payment method can't be turned on yet: what is missing, per method. */
export const PAYMENT_SETUP_ERRORS: Record<PaymentMethod, string> = {
  demo:
    'Demo checkout is disabled on live deployments so stores cannot receive fake orders. Use PayPal Sandbox or ' +
    'Stripe test keys to test checkout (or set ENABLE_DEMO_RAIL=1 in local dev).',
  paypal: 'Add the PayPal Client ID and Secret before enabling PayPal.',
  stripe: 'Add both the Stripe secret key and webhook signing secret before enabling Card (Stripe).',
  opennode: 'Add the OpenNode API key before enabling OpenNode.',
  lightning: 'Add your Lightning node URL and API key or password before enabling Lightning.',
};

interface SettingsCookies {
  get(name: string): { value: string } | undefined;
  set(
    name: string,
    value: string,
    options?: { path?: string; maxAge?: number; httpOnly?: boolean; sameSite?: 'lax' | 'strict' | 'none' },
  ): void;
  delete(name: string, options?: { path?: string }): void;
}

export interface SettingsPostContext {
  request: Request;
  cookies: SettingsCookies;
  redirect(path: string, status?: number): Response;
  locals: { admin?: AdminIdentity | null };
}

export interface SettingsPostState {
  validationError: string;
  flash: string | null;
}

/** Keep redirects and the flash cookie on a settings screen. Anything else falls back to General. */
export function settingsBackPath(path: string | undefined): SettingsBackPath {
  return (SETTINGS_BACK as readonly string[]).includes(path ?? '') ? (path as SettingsBackPath) : '/settings';
}

function consumeFlash(astro: SettingsPostContext, back: SettingsBackPath): string | null {
  const flash = astro.cookies.get('flash')?.value ?? null;
  if (flash) astro.cookies.delete('flash', { path: adminPath(back) });
  return flash;
}

/**
 * Settings POST. Fetch submits get 204, or 400 with the error text. A normal submit
 * redirects 303 back to `backPath` with a one-time flash, or returns the error so
 * the page can render it. GET only clears a flash left by the previous redirect.
 */
export async function handleSettingsPost(
  astro: SettingsPostContext,
  backPath: string = '/settings',
): Promise<Response | SettingsPostState> {
  const back = settingsBackPath(backPath);
  if (astro.request.method !== 'POST') {
    return { validationError: '', flash: consumeFlash(astro, back) };
  }

  const capabilities: RuntimeCapabilities = {
    vault: vaultReady(),
    authSecret: !!env.AUTH_SECRET,
    images: !!env.IMAGES,
    emailBinding: !!env.EMAIL,
    ai: !!env.AI,
    vectorize: !!env.VECTORIZE,
  };

  const form = await astro.request.formData();
  const action = form.get('_action');
  let validationError = '';
  let successNotice = 'Settings updated';
  // Every settings save is audited by section (never the values: they include payment and supplier keys).
  await audit(astro.locals.admin, 'settings_changed', String(action ?? 'general'), undefined, astro.request);
  // Each section submits its keys as `secret:<name>` inputs (blank = keep) plus an
  // optional `clear:<name>` checkbox (remove). Process them with the section's save.
  const applySecrets = async (names: SecretName[]) => {
    for (const n of names) {
      try {
        if (String(form.get(`clear:${n}`)) === '1') await setSecret(tenantDb(), n, null);
        else {
          const v = String(form.get(`secret:${n}`) ?? '').trim();
          if (v) await setSecret(tenantDb(), n, v);
        }
      } catch {
        // No SECRETS_KEK → can't store; ignore (the UI gates key inputs on the KEK).
      }
    }
  };
  if (action === 'toggle_payment') {
    const method = String(form.get('method') ?? '');
    // `disabled` carries the NEW state the click applies (1 = turn off, 0 = turn on).
    const disabled = String(form.get('disabled')) === '1';
    const current = await getStoreSettings(tenantDb());
    if (!isPaymentMethod(method)) {
      validationError = 'Unknown payment method.';
    } else if (!disabled && !isMethodAvailable(method, current, capabilities.vault)) {
      validationError = PAYMENT_SETUP_ERRORS[method];
    } else {
      await setPaymentMethodDisabled(tenantDb(), method, disabled);
    }
  } else if (action === 'toggle_feature') {
    const feature = String(form.get('feature') ?? '');
    const on = String(form.get('enabled')) === '1'; // `enabled` carries the NEW state
    if (feature === 'cart_enabled' || feature === 'buy_now_enabled') {
      await setFeatureEnabled(tenantDb(), feature, on);
    } else if (
      feature === 'discounts_enabled' ||
      feature === 'tax_enabled' ||
      feature === 'accounts_enabled' ||
      feature === 'image_optimize' ||
      feature === 'shipping_enabled'
    ) {
      let prerequisiteError = '';
      if (on && (feature === 'discounts_enabled' || feature === 'tax_enabled')) {
        const stripeSecret = await getSecret(tenantDb(), 'stripe_secret_key');
        const stripeWebhook = await getSecret(tenantDb(), 'stripe_webhook_secret');
        if (!stripeSecret || !stripeWebhook) {
          prerequisiteError = 'Configure Stripe before enabling this Stripe-only feature.';
        }
      } else if (on && feature === 'accounts_enabled') {
        if (!env.AUTH_SECRET) {
          prerequisiteError = 'Set AUTH_SECRET before enabling customer accounts.';
        } else if (!(await getEmailProvider())) {
          prerequisiteError = 'Enable and configure email before enabling customer accounts.';
        }
      } else if (on && feature === 'image_optimize' && !env.IMAGES) {
        prerequisiteError = 'Add the IMAGES binding and redeploy before enabling image optimization.';
      }
      if (prerequisiteError) {
        validationError = prerequisiteError;
      } else {
        // These default OFF, so store an explicit '1'/'0' (absent = inherit config).
        await setSetting(tenantDb(), feature, on ? '1' : '0');
      }
    }
  } else if (action === 'save_weight_unit') {
    // Display/input preference only: stored weights stay in grams, so changing the
    // unit never rewrites a single product row — forms simply re-render converted.
    const unit = String(form.get('weight_unit') ?? '');
    await setSetting(tenantDb(), 'weight_unit', isWeightUnit(unit) && unit !== 'g' ? unit : '');
  } else if (action === 'save_store') {
    // Empty → setSetting deletes the row → falls back to the STORE_NAME default.
    await setSetting(tenantDb(), 'store_name', String(form.get('store_name') ?? '').trim());
    const zone = normalizeTimeZone(String(form.get('time_zone') ?? ''));
    if (zone) {
      await setSetting(tenantDb(), 'time_zone', zone);
    } else {
      validationError = 'Enter a valid IANA time zone, such as UTC or America/New_York.';
    }
  } else if (action === 'save_logo') {
    const key = String(form.get('logo_image_key') ?? '').trim();
    if (!key) {
      // Empty → setSetting deletes the row → the header falls back to text.
      await setSetting(tenantDb(), 'logo_image_key', '');
    } else if (!(await setLogoFromMedia(tenantDb(), key))) {
      // One guarded statement, sourced from `media`: checking first and writing
      // second leaves a window where the file is deleted between the two, which
      // would persist a key that renders a broken logo on every page.
      validationError = 'That image is no longer in the media library.';
    }
  } else if (action === 'save_home') {
    // The selector submits public IDs (page:page_… / product:prod_…); resolve
    // them to the stored integer form here at the boundary. The stored setting
    // keeps its existing `page:<id>` / `product:<id>` shape — it never leaves
    // the server.
    const choice = String(form.get('home_page') ?? '').trim();
    let stored: string | null = null;
    if (choice === '') {
      stored = '';
    } else if (choice.startsWith('page:')) {
      const pid = parsePublicId(choice.slice('page:'.length), 'page');
      const page = pid ? await getPageByPublicId(tenantDb(), pid) : null;
      if (page) stored = `page:${page.id}`;
    } else if (choice.startsWith('product:')) {
      const pid = parsePublicId(choice.slice('product:'.length), 'product');
      const product = pid ? await getProductByPublicId(tenantDb(), pid) : null;
      if (product) stored = `product:${product.id}`;
    }
    if (stored !== null && (await homeTargetIsValid(tenantDb(), stored))) {
      // '' deletes the row, so the catalog list is the default by absence.
      await setSetting(tenantDb(), 'home_page', stored);
    } else {
      // Draft pages and inactive products are not valid targets — the same rule
      // the storefront resolves by, so the setting cannot point somewhere that
      // would silently fall back.
      validationError = 'Choose a published page or an active product.';
    }
  } else if (action === 'set_image_delivery') {
    const delivery = String(form.get('image_delivery') ?? '');
    if (delivery === 'cloudflare') {
      if (!onDemandImageDeliveryAvailable(getConfig().images.baseUrl)) {
        validationError =
          'Connect an HTTPS R2 custom domain and set IMAGE_BASE_URL before enabling on-demand images.';
      } else {
        await setSetting(tenantDb(), 'image_delivery', 'cloudflare');
      }
    } else if (delivery === 'original') {
      await setSetting(tenantDb(), 'image_delivery', null);
    } else {
      validationError = 'Choose a valid image delivery method.';
    }
  } else if (action === 'set_search') {
    // Runtime search backend. 'vector' needs the AI + VECTORIZE bindings; the
    // search dispatcher falls back to keyword (FTS5) at query time if they're absent.
    const provider = String(form.get('provider') ?? '');
    if (provider === 'vector' && !semanticSearchAvailable(capabilities)) {
      validationError = 'Add the AI and VECTORIZE bindings before enabling semantic search.';
    } else if (provider === 'fts' || provider === 'vector') {
      await setSetting(tenantDb(), 'search_provider', provider);
    }
  } else if (action === 'save_email') {
    // Whole Email section: config + the Resend key, in one save. Store only the
    // non-default config values so the table stays tidy (absent = default).
    const requestedEnabled = String(form.get('email_enabled')) === '1';
    const ep = String(form.get('email_provider') ?? '');
    const provider = ep === 'cloudflare' ? 'cloudflare' : 'resend';
    await setSetting(tenantDb(), 'email_provider', provider === 'cloudflare' ? 'cloudflare' : null);
    await setSetting(tenantDb(), 'email_from', String(form.get('email_from') ?? '').trim() || null);
    await setSetting(tenantDb(), 'email_from_name', String(form.get('email_from_name') ?? '').trim() || null);
    await setSetting(tenantDb(), 'email_notify_to', String(form.get('email_notify_to') ?? '').trim() || null);
    await applySecrets(['resend_api_key']);
    const providerReady = provider === 'cloudflare' ? !!env.EMAIL : !!(await getSecret(tenantDb(), 'resend_api_key'));
    const ready = providerReady || Boolean(getPlatformEmailProvider());
    await setSetting(tenantDb(), 'email_enabled', requestedEnabled && ready ? null : '0');
    if (requestedEnabled && !ready) {
      validationError =
        provider === 'cloudflare'
          ? 'Add the EMAIL binding and redeploy before enabling Cloudflare Email.'
          : 'Add a Resend API key before enabling email.';
    }
  } else if (action === 'save_turnstile') {
    const requestedEnabled = String(form.get('turnstile_enabled')) === '1';
    const siteKey = String(form.get('turnstile_site_key') ?? '').trim();
    await setSetting(tenantDb(), 'turnstile_site_key', siteKey || null);
    await applySecrets(['turnstile_secret_key']);
    const secret = await getSecret(tenantDb(), 'turnstile_secret_key');
    const ready = !!siteKey && !!secret;
    await setSetting(tenantDb(), 'turnstile_enabled', requestedEnabled && ready ? '1' : null);
    if (requestedEnabled && !ready) {
      validationError = 'Add both the Turnstile site key and secret before enabling bot protection.';
    }
  } else if (action === 'save_default') {
    const prov = String(form.get('payment_provider') ?? '');
    const current = await getStoreSettings(tenantDb());
    const disabled = new Set(current.disabledPaymentMethods);
    if (!isPaymentMethod(prov) || !isMethodAvailable(prov, current, capabilities.vault) || disabled.has(prov)) {
      validationError = 'Choose an enabled, configured payment method as the default.';
    } else {
      await setSetting(tenantDb(), 'payment_provider', prov === 'stripe' ? null : prov);
    }
  } else if (action === 'save_stripe') {
    await applySecrets(['stripe_secret_key', 'stripe_webhook_secret']);
  } else if (action === 'save_lightning') {
    const requestedBackend = String(form.get('lightning_backend') ?? '');
    if (requestedBackend !== 'lnbits' && requestedBackend !== 'phoenixd') {
      validationError = 'Choose a valid Lightning backend.';
    } else {
      const backend = requestedBackend;
      const urlField = backend === 'lnbits' ? 'lnbits_url' : 'phoenixd_url';
      const secretName: SecretName = backend === 'lnbits' ? 'lnbits_api_key' : 'phoenixd_password';
      const url = String(form.get(urlField) ?? '').trim();
      const suppliedSecret = String(form.get(`secret:${secretName}`) ?? '').trim();
      const clearSecret = form.get(`clear:${secretName}`) === '1';
      const existingSecret = clearSecret ? null : await getSecret(tenantDb(), secretName);
      validationError =
        lightningConfigurationError(backend, url, !clearSecret && (!!suppliedSecret || !!existingSecret)) ?? '';

      if (!validationError) {
        await setSetting(tenantDb(), 'lightning_backend', backend === 'lnbits' ? 'lnbits' : null);
        await setSetting(tenantDb(), urlField, url);
        await applySecrets([secretName]);
      }
    }
  } else if (action === 'save_shippo') {
    await applySecrets(['shippo_api_key']);
  } else if (action === 'save_opennode') {
    await setSetting(tenantDb(), 'opennode_api_url', String(form.get('opennode_api_url') ?? '').trim() || null);
    await applySecrets(['opennode_api_key']);
  } else if (action === 'save_paypal') {
    const envChoice = paypalEnvSetting(String(form.get('paypal_env') ?? '').trim());
    if (!envChoice) {
      validationError = 'Choose Sandbox or Live for PayPal.';
    } else {
      await setSetting(tenantDb(), 'paypal_env', envChoice);
      await applySecrets(['paypal_client_id', 'paypal_client_secret', 'paypal_webhook_id']);
    }
  } else if (action === 'save_discount_code') {
    const current = await getStoreSettings(tenantDb());
    const parsed = discountCodeFromFields(
      {
        code: String(form.get('code') ?? ''),
        kind: String(form.get('kind') ?? ''),
        value: String(form.get('value') ?? ''),
        firstOrderOnly: form.get('first_order_only') === '1',
        active: form.get('active') === '1',
      },
      getConfig().currency,
    );
    if ('error' in parsed) {
      validationError = parsed.error;
    } else {
      const saved = upsertDiscountCode(current.discountCodes, parsed);
      if ('error' in saved) validationError = saved.error;
      else await setSetting(tenantDb(), 'discount_codes', JSON.stringify(saved));
    }
  } else if (action === 'delete_discount_code') {
    const current = await getStoreSettings(tenantDb());
    const next = removeDiscountCode(current.discountCodes, String(form.get('code') ?? ''));
    await setSetting(tenantDb(), 'discount_codes', next.length ? JSON.stringify(next) : null);
  } else if (action === 'save_head_code') {
    const checked = validateHeadCode(String(form.get('head_code') ?? ''));
    if (!checked.ok) {
      validationError = checked.error;
    } else {
      await setSetting(tenantDb(), 'head_code', checked.value);
      successNotice = 'Head code saved.';
    }
  }
  // Admin saves are deliberately coarse and infrequent. Purge both public
  // dependency roots after the write rather than risk a newly added setting
  // silently missing its invalidation edge.
  await purgeCacheTags([CACHE_TAG.shell, CACHE_TAG.catalog]);
  // Background (JS) submit → no redirect; the client re-fetches + swaps the section.
  if (astro.request.headers.get('x-requested-with') === 'fetch') {
    return validationError ? new Response(validationError, { status: 400 }) : new Response(null, { status: 204 });
  }
  if (!validationError) {
    astro.cookies.set('flash', successNotice, {
      path: adminPath(back),
      maxAge: 15,
      httpOnly: true,
      sameSite: 'lax',
    });
    return astro.redirect(adminPath(back), 303);
  }
  return { validationError, flash: consumeFlash(astro, back) };
}
