/**
 * Small WebCrypto helpers shared by the admin sign-in links and sessions. Pure (no `cloudflare:workers`), so it is
 * unit-testable and mirrored by tools/lib/links.mjs (Node) for the local invite tool.
 * HMAC-SHA256 over a few dozen bytes costs about 0.1 ms in workerd (measured: SPIKE-RESULTS.md, M1-RESULTS.md).
 */
const enc = new TextEncoder();

export function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function b64urlEncode(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? enc.encode(bytes) : bytes;
  let bin = '';
  for (const b of data) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(s: string): string | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

export async function hmacHex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', k, enc.encode(message)));
}

/** Constant-time string compare. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 16 random bytes as base64url: the nonce of a link. */
export function randomNonce(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(16)));
}

/**
 * Per-store secret: HMAC-SHA256(authSecret, `${purpose}:${slug}`) as hex. A token or cookie signed for one store
 * (or one purpose) cannot verify for another, even though the Worker holds a single AUTH_SECRET.
 */
export async function derive(authSecret: string, purpose: string, slug: string): Promise<string> {
  return hmacHex(authSecret, `${purpose}:${slug}`);
}
