import { describe, expect, it } from 'vitest';
import { devPlatformAlias, devRootRedirect, platformNotFoundHtml } from './devEntry';

describe('dev root redirect', () => {
  it('sends localhost:8787/ to /op in dev', () => {
    expect(devRootRedirect({ dev: true, hostname: 'localhost', port: '8787', pathname: '/' })).toBe('/op');
    expect(devRootRedirect({ dev: true, hostname: '127.0.0.1', port: '8787', pathname: '/' })).toBe('/op');
  });

  it('does not redirect in production, on another port, or for any other path or host', () => {
    expect(devRootRedirect({ dev: false, hostname: 'localhost', port: '8787', pathname: '/' })).toBeNull();
    expect(devRootRedirect({ dev: true, hostname: 'localhost', port: '4321', pathname: '/' })).toBeNull();
    expect(devRootRedirect({ dev: true, hostname: 'localhost', port: '8787', pathname: '/op' })).toBeNull();
    expect(devRootRedirect({ dev: true, hostname: 'localhost', port: '8787', pathname: '/missing' })).toBeNull();
    expect(devRootRedirect({ dev: true, hostname: 'platform.localhost', port: '8787', pathname: '/' })).toBeNull();
    expect(devRootRedirect({ dev: true, hostname: 'alpha.localhost', port: '8787', pathname: '/' })).toBeNull();
  });
});

describe('dev platform alias', () => {
  it('resolves the entry host as the platform host in dev only', () => {
    expect(devPlatformAlias({ dev: true, hostname: 'localhost', platformHost: 'platform.localhost' })).toBe(
      'platform.localhost',
    );
    expect(devPlatformAlias({ dev: false, hostname: 'localhost', platformHost: 'platform.localhost' })).toBeNull();
    expect(devPlatformAlias({ dev: true, hostname: 'platform.localhost', platformHost: 'platform.localhost' })).toBeNull();
    expect(devPlatformAlias({ dev: true, hostname: 'alpha.localhost', platformHost: 'platform.localhost' })).toBeNull();
  });
});

describe('platform 404', () => {
  it('names no store, and shows the dev links only in dev', () => {
    const dev = platformNotFoundHtml(true);
    const prod = platformNotFoundHtml(false);
    for (const html of [dev, prod]) {
      expect(html).toContain('<h1>Page not found</h1>');
      expect(html).toContain('tulid platform');
      expect(html).not.toContain('alpha');
      expect(html).not.toContain('/s/');
    }
    expect(dev).toContain('href="/op"');
    expect(dev).toContain('Operator console');
    expect(dev).toContain('href="/api/dev-links"');
    expect(dev).toContain('Sign-in links');
    expect(prod).not.toContain('/api/dev-links');
    expect(prod).not.toContain('Operator console');
    expect(prod).not.toContain('href="/op"');
  });
});
