/** Local entry on the dev server. Production never calls these with `dev: true`. */

export const DEV_ENTRY_PORT = '8787';

const ENTRY_HOSTS = new Set(['localhost', '127.0.0.1']);

/** `localhost` and `127.0.0.1` only. `*.localhost` is a real store or the platform host. */
export function isDevEntryHost(hostname: string): boolean {
  return ENTRY_HOSTS.has(hostname.trim().toLowerCase().replace(/\.$/, ''));
}

/**
 * Dev only: `http://localhost:8787/` and `http://127.0.0.1:8787/` go to the operator console.
 * Any other host, port, or path stays on the normal resolver. Production (`dev: false`) never redirects.
 */
export function devRootRedirect(input: {
  dev: boolean;
  hostname: string;
  port: string;
  pathname: string;
}): '/op' | null {
  if (!input.dev || input.port !== DEV_ENTRY_PORT || !isDevEntryHost(input.hostname)) return null;
  const path = input.pathname.replace(/\/+$/, '') || '/';
  return path === '/' ? '/op' : null;
}

/**
 * Dev only: treat the entry host as the platform host so `/op` and `/app` answer on localhost.
 * Returns the platform hostname to resolve as, or null when the request's own host must be used.
 */
export function devPlatformAlias(input: {
  dev: boolean;
  hostname: string;
  platformHost: string | null;
}): string | null {
  if (!input.dev || !input.platformHost || !isDevEntryHost(input.hostname)) return null;
  return input.platformHost;
}

/**
 * The platform 404. No store name, slug, or hostname. In dev it also links to the operator
 * console and the sign-in link viewer; production does not.
 */
export function platformNotFoundHtml(dev: boolean): string {
  const links = dev
    ? '<nav><a href="/op">Operator console</a><a href="/api/dev-links">Sign-in links</a></nav>'
    : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Page not found</title><link rel="stylesheet" href="/auth.css"></head><body class="auth"><main class="auth-main"><p class="auth-brand">tulid platform</p><h1 class="auth-h1">Page not found</h1><p class="auth-lead">That address is not on this platform.</p>${links}</main></body></html>`;
}
