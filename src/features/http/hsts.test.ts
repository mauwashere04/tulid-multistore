import { describe, expect, it } from 'vitest';
import { HSTS_VALUE, hstsHeader } from './hsts';

describe('hstsHeader', () => {
  it('sends max-age on the platform host over HTTPS and never includeSubDomains', () => {
    expect(
      hstsHeader({
        protocol: 'https:',
        hostname: 'storepier.example.workers.dev',
        platformHostname: 'storepier.example.workers.dev',
        verifiedCustomDomain: false,
      }),
    ).toBe(HSTS_VALUE);
    expect(HSTS_VALUE).not.toContain('includeSubDomains');
  });

  it('sends the same header on a verified custom domain', () => {
    expect(
      hstsHeader({
        protocol: 'https:',
        hostname: 'shop.example.com',
        platformHostname: 'storepier.example.workers.dev',
        verifiedCustomDomain: true,
      }),
    ).toBe(HSTS_VALUE);
  });

  it('sends nothing on HTTP, including localhost, and nothing on an unknown host', () => {
    expect(
      hstsHeader({
        protocol: 'http:',
        hostname: 'platform.localhost',
        platformHostname: 'platform.localhost',
        verifiedCustomDomain: false,
      }),
    ).toBeNull();
    expect(
      hstsHeader({
        protocol: 'http:',
        hostname: 'shop.example.com',
        platformHostname: 'storepier.example.workers.dev',
        verifiedCustomDomain: true,
      }),
    ).toBeNull();
    expect(
      hstsHeader({
        protocol: 'https:',
        hostname: 'other.example',
        platformHostname: 'storepier.example.workers.dev',
        verifiedCustomDomain: false,
      }),
    ).toBeNull();
  });

  it('treats every HTTPS host as the platform host when the platform origin is unset', () => {
    expect(
      hstsHeader({
        protocol: 'https:',
        hostname: 'storepier.example.workers.dev',
        platformHostname: null,
        verifiedCustomDomain: false,
      }),
    ).toBe(HSTS_VALUE);
  });
});
