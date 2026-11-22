import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { hashPassword, verifyPassword } from '../features/auth/password';
import { signSession } from '../features/auth/session';
import { readLink, signLink, type LinkPayload } from '../features/auth/links';
import { createSession, readSession as readAdminSession } from '../features/auth/store';
import { randomNonce } from '../features/auth/hmac';
import { currentTenant } from '../features/tenant/context';
import { isLoopbackHost } from '../features/tenant/registry';

export const prerender = false;

// DEV-ONLY crypto bench (tulid M0 spike). Times the real hashPassword / verifyPassword (PBKDF2-SHA256, 100k
// iterations) and a magic-link style HMAC inside workerd.
//
// Guard: the route answers only when BENCH_ENABLED=1 is set AND the request host is loopback. BENCH_ENABLED
// lives only in the gitignored .dev.vars, which is never uploaded, so a deployed Worker (and any other host)
// gets a plain 404 and does no work.
//   GET /api/dev-bench?op=pbkdf2-hash|pbkdf2-verify|hmac-magic|hmac-session|link-issue|link-verify|
//                       session-issue|session-verify|noop&n=1
function benchAllowed(url: URL): boolean {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  return flag === '1' && isLoopbackHost(url.hostname);
}

const notFound = () => new Response('Not found', { status: 404 });

let storedHash: string | null = null; // computed once per isolate, outside the timed section

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** One magic-link token: HMAC-SHA256(key, "email|expiry|nonce"), hex encoded. Import + sign + verify compare. */
async function magicLinkHmac(): Promise<boolean> {
  const key = await crypto.subtle.importKey('raw', enc.encode('spike-auth-secret'), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  const payload = `shopper@example.com|${Math.floor(Date.now() / 1000) + 900}|${crypto.randomUUID()}`;
  const sig = hex(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
  const again = hex(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
  return sig === again;
}

// The M1 sign-in scheme (needs a tenant Host so the per-store keys exist):
//   link-issue      signLink(): build the payload and sign it            (no database; the row write is I/O, not CPU)
//   link-verify     readLink(): parse, store binding, expiry, HMAC check  (the check on every link click)
//   session-issue   signSession(): sign a cookie payload
//   session-verify  readSession(): parse and verify a cookie              (the per-request check; the user row read is I/O)
let benchLink: string | null = null;
let benchSession: string | null = null;

async function benchLinkPayload(): Promise<LinkPayload> {
  return { k: 'login', s: currentTenant().slug, e: 'owner@example.com', n: randomNonce(), x: Math.floor(Date.now() / 1000) + 900 };
}

export const GET: APIRoute = async ({ url }) => {
  if (!benchAllowed(url)) return notFound();

  const op = url.searchParams.get('op') ?? 'noop';
  const n = Math.min(Math.max(Number(url.searchParams.get('n') ?? 1) || 1, 1), 200);
  const pepper = String((env as { AUTH_PASSWORD_PEPPER?: string }).AUTH_PASSWORD_PEPPER || 'bench-pepper');
  if (op === 'pbkdf2-verify' && !storedHash) storedHash = await hashPassword('spike-password', pepper);
  // Pre-built inputs stay outside the timed section.
  if (op === 'link-verify') benchLink = await signLink(await benchLinkPayload());
  if (op === 'session-verify' && !benchSession) {
    benchSession = (await createSession({ kind: 'admin', email: 'owner@example.com', purpose: 'session', activeTenantId: currentTenant().id })).id;
  }

  const ms: number[] = [];
  for (let i = 0; i < n; i++) {
    const payload = op === 'link-issue' ? await benchLinkPayload() : null; // nonce generation excluded from the timing
    const t0 = performance.now();
    if (op === 'pbkdf2-hash') await hashPassword('spike-password', pepper);
    else if (op === 'pbkdf2-verify') await verifyPassword('spike-password', storedHash!, pepper);
    else if (op === 'hmac-magic') await magicLinkHmac();
    else if (op === 'hmac-session') await signSession('spike-auth-secret', 'cred', 3600, Date.now() / 1000);
    else if (op === 'link-issue') await signLink(payload!);
    else if (op === 'link-verify') {
      if (!(await readLink(benchLink))) return new Response('link-verify failed', { status: 500 });
    } else if (op === 'session-issue') {
      await createSession({ kind: 'admin', email: 'owner@example.com', purpose: 'session', activeTenantId: currentTenant().id });
    } else if (op === 'session-verify') {
      if (!(await readAdminSession(benchSession, 'admin'))) return new Response('session-verify failed', { status: 500 });
    } else if (op !== 'noop') return new Response('Unknown op', { status: 400 });
    ms.push(performance.now() - t0);
  }

  return Response.json({ op, n, ms });
};
