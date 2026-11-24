import type { RateLimit } from '@cloudflare/workers-types';

export type RateLimitBucket = 'auth' | 'checkout' | 'search';

/** Public routes that can spend scarce resources or amplify credential abuse. */
export function rateLimitBucket(
  method: string,
  pathname: string,
  hasSearchQuery = false,
): RateLimitBucket | null {
  if (
    method === 'GET' &&
    hasSearchQuery &&
    (pathname === '/search' || pathname === '/api/products')
  ) {
    return 'search';
  }
  if (method !== 'POST') return null;
  if (
    pathname === '/app/login' ||
    pathname === '/app/code' ||
    pathname === '/app/forgot' ||
    pathname === '/app/reset' ||
    pathname === '/app/verify' ||
    pathname === '/account/login' ||
    pathname === '/account/code' ||
    pathname === '/op/login' ||
    pathname === '/op/code' ||
    pathname === '/op/forgot' ||
    pathname === '/op/reset' ||
    pathname === '/op/verify'
  ) {
    return 'auth';
  }
  if (pathname === '/api/checkout' || pathname === '/checkout' || pathname.startsWith('/pay/')) {
    return 'checkout';
  }
  if (/^\/api\/popups\/[^/]+\/signup$/.test(pathname)) return 'auth';
  return null;
}

/**
 * Anonymous auth and checkout requests have no trustworthy user id yet. Scope the
 * edge counter to the store + route + connecting client. The route keeps login
 * and checkout budgets independent. A store id keeps path-mode stores on one host
 * apart; without one, the hostname does.
 */
export function anonymousRateLimitKey(request: Request, pathname: string, scope?: string | null): string {
  const client = request.headers.get('cf-connecting-ip')?.trim() || 'unknown-client';
  const host = new URL(request.url).hostname;
  return `${scope || host}:${pathname}:${client}`;
}

export async function checkRateLimit(
  limiter: RateLimit | undefined,
  request: Request,
  pathname: string,
  scope?: string | null,
): Promise<boolean> {
  // Old/custom Wrangler configs may not have adopted the binding yet. Keep the
  // storefront available while the checked-in configs make throttling the normal
  // production path.
  if (!limiter) return true;
  const result = await limiter.limit({ key: anonymousRateLimitKey(request, pathname, scope) });
  return result.success;
}

export function rateLimitedResponse(pathname: string): Response {
  const api = pathname.startsWith('/api/');
  return new Response(
    api
      ? JSON.stringify({ error: 'Too many requests. Try again shortly.' })
      : 'Too many requests. Try again shortly.',
    {
      status: 429,
      headers: {
        'cache-control': 'no-store',
        'content-type': api ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
        'retry-after': '60',
        ...(pathname === '/api/checkout' || pathname === '/api/products'
          ? { 'access-control-allow-origin': '*' }
          : {}),
      },
    },
  );
}
