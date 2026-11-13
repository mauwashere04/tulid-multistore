import { env } from 'cloudflare:workers';
import { currentTenant } from '../tenant/context';
import { derive } from './hmac';

const cache = new Map<string, string>();

/** True when the Worker has the signing secret. Without it nothing signed can be issued or trusted. */
export function authConfigured(): boolean {
  return !!env.AUTH_SECRET;
}

/**
 * The signing secret for one purpose in one store ('session', 'link', 'customer', 'jump'). Derived once per
 * isolate (two HMACs) and cached; the derived value is itself only an HMAC key and reveals nothing of AUTH_SECRET.
 */
export async function deriveSecret(purpose: string, slug: string = currentTenant().slug): Promise<string> {
  const base = env.AUTH_SECRET;
  if (!base) throw new Error('AUTH_SECRET is not set.');
  const k = `${purpose}:${slug}`;
  let v = cache.get(k);
  if (!v) {
    v = await derive(base, purpose, slug);
    cache.set(k, v);
  }
  return v;
}
