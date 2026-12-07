import { describe, expect, it } from 'vitest';
import { OWNER_STORE_OFF, OWNER_SWITCH_OFF, OWNER_UNAVAILABLE, selfServeStatus, type SelfServeStatus } from './capability';
import type { SaasEnv } from './saas';

const zone = 'a'.repeat(32);
const ready: SaasEnv = { SAAS_ZONE_ID: zone, SAAS_CNAME_TARGET: 'stores.example.com', CF_SAAS_API_TOKEN: 'token-value' };

function gate(env: SaasEnv, platformSwitch: boolean, storeAllowed: boolean): SelfServeStatus {
  return selfServeStatus({ env, platformSwitch, storeAllowed });
}

describe('self-serve gating', () => {
  it('is unavailable when nothing is set', () => {
    const status = gate({}, false, true);
    expect(status.configured).toBe(false);
    expect(status.missing).toEqual(['SAAS_ZONE_ID', 'SAAS_CNAME_TARGET', 'CF_SAAS_API_TOKEN']);
    expect(status.available).toBe(false);
    expect(status.reason).toBe(OWNER_UNAVAILABLE);
  });

  it('lists only the missing names when partly set', () => {
    const status = gate({ SAAS_ZONE_ID: zone }, false, true);
    expect(status.configured).toBe(false);
    expect(status.missing).toEqual(['SAAS_CNAME_TARGET', 'CF_SAAS_API_TOKEN']);
    expect(status.reason).toBe(OWNER_UNAVAILABLE);
  });

  it('treats an invalid zone id as not configured', () => {
    const status = gate({ ...ready, SAAS_ZONE_ID: 'not-a-zone' }, true, true);
    expect(status.configured).toBe(false);
    expect(status.missing).toEqual(['SAAS_ZONE_ID']);
    expect(status.available).toBe(false);
  });

  it('stays off when configured until the platform switch is on', () => {
    const status = gate(ready, false, true);
    expect(status.configured).toBe(true);
    expect(status.missing).toEqual([]);
    expect(status.platformOn).toBe(false);
    expect(status.available).toBe(false);
    expect(status.reason).toBe(OWNER_SWITCH_OFF);
  });

  it('is available when configured, switched on, and allowed for the store', () => {
    const status = gate(ready, true, true);
    expect(status.available).toBe(true);
    expect(status.reason).toBe('');
  });

  it('is off for one store when that flag is off', () => {
    const status = gate(ready, true, false);
    expect(status.configured).toBe(true);
    expect(status.platformOn).toBe(true);
    expect(status.storeAllowed).toBe(false);
    expect(status.available).toBe(false);
    expect(status.reason).toBe(OWNER_STORE_OFF);
  });
});
