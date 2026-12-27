import { currentTenant, tenantDb } from '../../tenant/context';
import { hooksUrl } from '../../tenant/storeUrl';
import { audit } from '../../auth/audit';
import type { SettingsPostContext, SettingsPostState } from '../../settings/post';
import { setSetting } from '../../settings/db';
import { getSecret, setSecret, vaultReady, type SecretName } from '../../secrets/store';
import { adminPath } from '../../../config/addressing';
import { EPROLO_WEBHOOK_ORDER_SHIPPED, type FetchLike } from './client';
import { eproloModeSetting } from './mode';
import { NOT_CONNECTED_ERROR } from './push';
import { eproloClientFor, hasEproloLiveKeys, loadEproloSettings } from './runtime';

/**
 * POST handler for Settings > Suppliers. Same contract as handleSettingsPost (features/settings/post.ts): a normal
 * submit redirects 303 back with a one-time flash, or returns the error for the page to render in <FormErrors>.
 * GET only consumes the flash. `fetch` and `webhookUrl` are injectable for tests.
 */
const BACK = '/settings/suppliers';
const KEY_NAMES: SecretName[] = ['eprolo_api_key', 'eprolo_api_secret'];

export interface SupplierPostOptions {
  fetch?: FetchLike;
  webhookUrl?: () => string;
}

function consumeFlash(astro: SettingsPostContext): string | null {
  const flash = astro.cookies.get('flash')?.value ?? null;
  if (flash) astro.cookies.delete('flash', { path: adminPath(BACK) });
  return flash;
}

function randomSignKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function handleSupplierSettingsPost(
  astro: SettingsPostContext,
  options: SupplierPostOptions = {},
): Promise<Response | SettingsPostState> {
  if (astro.request.method !== 'POST') return { validationError: '', flash: consumeFlash(astro) };

  const db = tenantDb();
  const form = await astro.request.formData();
  const action = String(form.get('_action') ?? '');
  // Audited by section only, never the values: they include supplier keys.
  await audit(astro.locals.admin, 'settings_changed', action || 'suppliers', undefined, astro.request);

  let validationError = '';
  let notice = 'Supplier settings saved.';

  if (action === 'save_eprolo') {
    const mode = eproloModeSetting(String(form.get('eprolo_mode') ?? '').trim());
    if (!mode) {
      validationError = 'Choose Sandbox or Live for EPROLO.';
    } else {
      for (const name of KEY_NAMES) {
        try {
          if (String(form.get(`clear:${name}`)) === '1') await setSecret(db, name, null);
          else {
            const value = String(form.get(`secret:${name}`) ?? '').trim();
            if (value) await setSecret(db, name, value);
          }
        } catch {
          // No SECRETS_KEK: the page disables the key inputs, so there is nothing to store.
        }
      }
      let enabled = String(form.get('eprolo_enabled')) === '1';
      if (enabled && mode === 'live' && !(await hasEproloLiveKeys(db))) {
        validationError = 'Add your EPROLO API key and secret before turning on Live mode.';
        enabled = false;
      }
      await setSetting(db, 'eprolo_mode', mode === 'live' ? 'live' : null);
      await setSetting(db, 'eprolo_enabled', enabled ? '1' : null);
      await setSetting(db, 'eprolo_auto_push', String(form.get('eprolo_auto_push')) === '1' ? '1' : null);
      notice = 'EPROLO settings saved.';
    }
  } else if (action === 'eprolo_test' || action === 'eprolo_register_webhook' || action === 'eprolo_delete_webhook') {
    const settings = await loadEproloSettings(db);
    const client = await eproloClientFor(db, settings, options.fetch);
    const modeLabel = settings.mode === 'live' ? 'Live' : 'Sandbox';
    if (!client) {
      validationError = NOT_CONNECTED_ERROR;
    } else if (action === 'eprolo_test') {
      try {
        const res = await client.testConnection();
        notice = `Connected to EPROLO (${modeLabel}) — ${res.categories} product categories available.`;
      } catch (err) {
        validationError = `EPROLO connection failed: ${(err as Error).message}`;
      }
    } else if (action === 'eprolo_register_webhook') {
      if (!vaultReady()) {
        validationError = 'Set up key storage (SECRETS_KEK) before registering the EPROLO webhook.';
      } else {
        const url = options.webhookUrl ? options.webhookUrl() : hooksUrl(currentTenant(), 'eprolo');
        // The sign key is stored BEFORE EPROLO learns it, so no push can arrive signed with a key we don't hold.
        const signKey = (await getSecret(db, 'eprolo_webhook_sign_key')) ?? randomSignKey();
        await setSecret(db, 'eprolo_webhook_sign_key', signKey);
        try {
          await client.setWebhookUrl({ url, signKey, type: EPROLO_WEBHOOK_ORDER_SHIPPED });
          await setSetting(db, 'eprolo_webhook_url', url);
          notice = `EPROLO webhook registered (${modeLabel}): ${url}`;
        } catch (err) {
          validationError = `EPROLO webhook registration failed: ${(err as Error).message}`;
        }
      }
    } else {
      try {
        await client.deleteWebhook(EPROLO_WEBHOOK_ORDER_SHIPPED);
        await setSetting(db, 'eprolo_webhook_url', null);
        notice = 'EPROLO webhook removed.';
      } catch (err) {
        validationError = `EPROLO webhook removal failed: ${(err as Error).message}`;
      }
    }
  } else {
    validationError = 'Unknown supplier action.';
  }

  if (!validationError) {
    astro.cookies.set('flash', notice, { path: adminPath(BACK), maxAge: 15, httpOnly: true, sameSite: 'lax' });
    return astro.redirect(adminPath(BACK), 303);
  }
  return { validationError, flash: consumeFlash(astro) };
}
