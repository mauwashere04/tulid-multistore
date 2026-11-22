/** One year. No includeSubDomains: a store's hostname must not force HTTPS onto names it does not own. */
export const HSTS_VALUE = 'max-age=31536000';

/**
 * HSTS for this response, or null when it must not be sent.
 * Only HTTPS, and only the platform host or a verified custom domain (a store hostname in the registry).
 * An unknown host, and every http:// request (including localhost), gets nothing.
 * When the platform origin is unset, every host that is not a store hostname is the platform host.
 */
export function hstsHeader(input: {
  protocol: string;
  hostname: string;
  /** Hostname of STOREPIER_BASE_ORIGIN, or null when that origin is unset. */
  platformHostname: string | null;
  /** The request resolved as a store on its own hostname. */
  verifiedCustomDomain: boolean;
}): string | null {
  if (input.protocol !== 'https:') return null;
  if (input.verifiedCustomDomain) return HSTS_VALUE;
  if (!input.platformHostname) return HSTS_VALUE;
  if (input.hostname === input.platformHostname) return HSTS_VALUE;
  return null;
}
