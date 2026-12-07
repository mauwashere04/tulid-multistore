import { saasConfig, type SaasEnv } from './saas';

export const OPERATOR_UNAVAILABLE =
  'Unavailable: no platform domain configured. Add a domain to Cloudflare and set SAAS_ZONE_ID, SAAS_CNAME_TARGET and CF_SAAS_API_TOKEN to turn this on.';
export const OWNER_UNAVAILABLE = "Custom domains aren't available on this platform yet. Ask your developer.";
export const OWNER_SWITCH_OFF = 'Custom domains are turned off on this platform. Ask your developer.';
export const OWNER_STORE_OFF = "Custom domains aren't turned on for your store. Ask your developer.";
export const DOMAIN_READY_HOWTO = 'Type the address you want, add the records shown, wait for Connected.';

export const SWITCH_KEY = 'domains:self_serve';

export interface SelfServeStatus {
  configured: boolean;
  missing: string[];
  platformOn: boolean;
  storeAllowed: boolean;
  available: boolean;
  /** Owner text for the first failing condition. Empty when self-serve is available. */
  reason: string;
}

export function operatorUnavailable(status: Pick<SelfServeStatus, 'missing'>): string {
  if (status.missing.length === 0) return OPERATOR_UNAVAILABLE;
  return `${OPERATOR_UNAVAILABLE} Missing: ${status.missing.join(', ')}.`;
}

/** Pure. Developer mode never calls this. Config is read on every call, never cached. */
export function selfServeStatus(input: {
  env: SaasEnv;
  platformSwitch: boolean;
  storeAllowed: boolean;
}): SelfServeStatus {
  const cfg = saasConfig(input.env);
  const configured = cfg.ok;
  const missing = cfg.ok ? [] : cfg.missing;
  const platformOn = input.platformSwitch;
  const storeAllowed = input.storeAllowed;
  let reason = '';
  if (!configured) reason = OWNER_UNAVAILABLE;
  else if (!platformOn) reason = OWNER_SWITCH_OFF;
  else if (!storeAllowed) reason = OWNER_STORE_OFF;
  return {
    configured,
    missing,
    platformOn,
    storeAllowed,
    available: configured && platformOn && storeAllowed,
    reason,
  };
}
