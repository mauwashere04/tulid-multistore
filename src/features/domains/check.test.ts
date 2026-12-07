import { describe, expect, it } from 'vitest';
import { checkDeveloperDomain } from './check';

function respond(status: number, body: string, headers: Record<string, string> = {}): typeof fetch {
  return async () => new Response(body, { status, headers });
}

describe('developer domain check', () => {
  it('accepts this store', async () => {
    const result = await checkDeveloperDomain('shop.example.com', 'acme', respond(200, JSON.stringify({ storepier: true, store: 'acme' })));
    expect(result.kind).toBe('ok');
    expect(result.message).toBe('That domain reaches this store.');
  });

  it('reports a different store', async () => {
    const result = await checkDeveloperDomain('shop.example.com', 'acme', respond(200, JSON.stringify({ storepier: true, store: 'other' })));
    expect(result).toMatchObject({ kind: 'wrong_store', message: 'That domain reaches a different store' });
  });

  it('reports a 200 that is not StorePier', async () => {
    const html = await checkDeveloperDomain('shop.example.com', 'acme', respond(200, '<html></html>', { 'content-type': 'text/html' }));
    expect(html.kind).toBe('not_storepier');
    const odd = await checkDeveloperDomain('shop.example.com', 'acme', respond(200, JSON.stringify({ ok: true })));
    expect(odd.kind).toBe('not_storepier');
  });

  it('reports a redirect host', async () => {
    const result = await checkDeveloperDomain(
      'shop.example.com',
      'acme',
      respond(301, '', { location: 'https://other.example/path' }),
    );
    expect(result.kind).toBe('redirected');
    expect(result.locationHost).toBe('other.example');
    expect(result.message).toBe('That domain redirects to other.example.');
  });

  it('reports an HTTP error', async () => {
    const result = await checkDeveloperDomain('shop.example.com', 'acme', respond(502, 'bad gateway'));
    expect(result).toMatchObject({ kind: 'http_error', httpStatus: 502 });
    expect(result.message).toBe('That domain returned HTTP 502.');
  });

  it('hides network errors', async () => {
    const fetchFn: typeof fetch = async () => {
      throw new Error('SECRET-NETWORK getaddrinfo');
    };
    const result = await checkDeveloperDomain('shop.example.com', 'acme', fetchFn);
    expect(result.kind).toBe('unreachable');
    expect(result.message).toBe('Could not connect. Check the Cloudflare custom domain or route and that DNS has propagated.');
    expect(result.message).not.toContain('SECRET-NETWORK');
  });
});
