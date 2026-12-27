import { EPROLO_SANDBOX_KEY, EPROLO_SANDBOX_SECRET, type EproloCredentials } from './client';

/**
 * EPROLO connection state, as Settings > Suppliers shows it. Pure, so the badge rules are unit-tested.
 *
 *   sandbox  EPROLO's published test keys; nothing real is ordered.
 *   live     the store's own key and secret from the vault.
 */
export type EproloMode = 'sandbox' | 'live';

export interface EproloSettings {
  enabled: boolean;
  autoPush: boolean;
  mode: EproloMode;
  /** The URL last registered with EPROLO's Set Up Webhook, or null. */
  webhookUrl: string | null;
}

export interface EproloStatus {
  tone: 'ok' | 'wa';
  badge: 'Live' | 'Sandbox' | 'Not connected';
  detail: string;
}

export function eproloModeSetting(value: string | null | undefined): EproloMode | null {
  return value === 'sandbox' || value === 'live' ? value : null;
}

/** Settings rows -> EPROLO settings. Absent mode is sandbox, so a fresh store can never order for real by accident. */
export function parseEproloSettings(get: (key: string) => string | null | undefined): EproloSettings {
  return {
    enabled: get('eprolo_enabled') === '1',
    autoPush: get('eprolo_auto_push') === '1',
    mode: eproloModeSetting(get('eprolo_mode')) ?? 'sandbox',
    webhookUrl: get('eprolo_webhook_url') || null,
  };
}

export function eproloStatus(settings: Pick<EproloSettings, 'enabled' | 'mode'>, hasLiveKeys: boolean): EproloStatus {
  if (!settings.enabled) return { tone: 'wa', badge: 'Not connected', detail: 'Off — turn on to sync products and orders' };
  if (settings.mode === 'sandbox') {
    return { tone: 'wa', badge: 'Sandbox', detail: 'Sandbox (EPROLO test keys — no real orders)' };
  }
  if (!hasLiveKeys) return { tone: 'wa', badge: 'Not connected', detail: 'Add your EPROLO API key and secret to go live' };
  return { tone: 'ok', badge: 'Live', detail: 'Live (orders are placed with EPROLO)' };
}

/** The credentials a mode signs with, or null when live keys are missing. */
export function eproloCredentials(
  mode: EproloMode,
  apiKey: string | null | undefined,
  apiSecret: string | null | undefined,
): EproloCredentials | null {
  if (mode === 'sandbox') return { apiKey: EPROLO_SANDBOX_KEY, apiSecret: EPROLO_SANDBOX_SECRET };
  return apiKey && apiSecret ? { apiKey, apiSecret } : null;
}
