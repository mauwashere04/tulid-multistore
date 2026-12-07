import { describe, expect, it } from 'vitest';
import { getPlatformEntry } from '../tenant/registry';
import { domainHostnameError, mapCfStatus } from './model';

const dev = { dev: true };

describe('domain hostname rules', () => {
  it('accepts a normal hostname', () => {
    expect(domainHostnameError('Shop.Example.com', dev)).toBeNull();
  });

  it('rejects a name with no dot, an IP, workers.dev, the CNAME target, and localhost outside dev', () => {
    expect(domainHostnameError('shop', dev)).toMatch(/dot/);
    expect(domainHostnameError('192.168.0.1', dev)).toMatch(/IP address/);
    expect(domainHostnameError('store.workers.dev', dev)).toMatch(/workers\.dev/);
    expect(domainHostnameError('stores.example.com', { ...dev, cnameTarget: 'stores.example.com' })).toMatch(/CNAME target/);
    expect(domainHostnameError('shop.localhost', { dev: false })).toMatch(/localhost/);
    expect(domainHostnameError('shop.localhost', dev)).toBeNull();
  });

  it('rejects the platform host when one is configured', () => {
    const host = getPlatformEntry()?.hostnames[0];
    if (!host) return;
    expect(domainHostnameError(host, dev)).toBeTruthy();
  });
});

describe('Cloudflare status mapping', () => {
  it('is pending without an id, active only when both are active, error on a failure value, else verifying', () => {
    expect(mapCfStatus('active', 'active', false)).toBe('pending');
    expect(mapCfStatus('active', 'active', true)).toBe('active');
    expect(mapCfStatus('active', 'pending_validation', true)).toBe('verifying');
    expect(mapCfStatus('pending', 'initializing', true)).toBe('verifying');
    for (const bad of ['blocked', 'validation_timed_out', 'issuance_timed_out', 'deployment_timed_out', 'deleted', 'test_failed', 'expired']) {
      expect(mapCfStatus(bad, 'active', true)).toBe('error');
      expect(mapCfStatus('active', bad, true)).toBe('error');
    }
  });
});
