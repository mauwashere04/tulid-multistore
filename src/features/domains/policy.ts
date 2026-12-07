import type { KVNamespace } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { platformAudit } from '../platform/actions';
import { platformDb } from '../tenant/context';
import { operatorUnavailable, selfServeStatus, SWITCH_KEY, type SelfServeStatus } from './capability';
import { readStoreAllowed, writeStoreAllowed } from './store';

function kv(): KVNamespace | null {
  const binding = (env as unknown as { PLATFORM_KV?: KVNamespace }).PLATFORM_KV;
  return binding ?? null;
}

export async function readPlatformSwitch(): Promise<boolean> {
  try {
    const binding = kv();
    if (!binding) return false;
    return (await binding.get(SWITCH_KEY)) === '1';
  } catch {
    return false;
  }
}

/** Refuses to turn the platform switch on while the three settings are missing or invalid. */
export async function writePlatformSwitch(on: boolean, operator: string): Promise<{ error?: string }> {
  const status = selfServeStatus({ env, platformSwitch: false, storeAllowed: true });
  if (on && !status.configured) return { error: operatorUnavailable(status) };
  const binding = kv();
  if (!binding) return { error: 'Platform storage is not available.' };
  await binding.put(SWITCH_KEY, on ? '1' : '0');
  await platformAudit(operator, on ? 'domains_self_serve_on' : 'domains_self_serve_off', null, {});
  return {};
}

export async function setStoreSelfServe(tenantId: string, allowed: boolean, operator: string): Promise<void> {
  await writeStoreAllowed(platformDb(), tenantId, allowed);
  await platformAudit(operator, allowed ? 'domain_store_allow_on' : 'domain_store_allow_off', tenantId, {});
}

export async function loadSelfServeStatus(tenantId: string): Promise<SelfServeStatus> {
  const [platformOn, storeAllowed] = await Promise.all([readPlatformSwitch(), readStoreAllowed(platformDb(), tenantId)]);
  return selfServeStatus({ env, platformSwitch: platformOn, storeAllowed });
}
