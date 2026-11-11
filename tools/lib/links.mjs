// Node mirror of src/features/auth/links.ts + derive.ts, for local tools only (issue an invite without a mail
// provider). The Worker and this file must agree on: payload shape, base64url, and the per-store key
//   derive(AUTH_SECRET, "link:<slug>") = hex(HMAC-SHA256(AUTH_SECRET, "link:<slug>"))
//   token = base64url(JSON payload) + "." + hex(HMAC-SHA256(derivedHexString as UTF-8 key, base64url part))
// tools/auth-check.mjs proves they agree by having the running Worker accept an invite made here.
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** AUTH_SECRET from the repo-root .dev.vars (local development only). */
export function devAuthSecret() {
  const text = readFileSync(join(root, '.dev.vars'), 'utf8');
  const m = /^AUTH_SECRET=(.+)$/m.exec(text);
  if (!m) throw new Error('AUTH_SECRET missing from .dev.vars');
  return m[1].trim();
}

export const derive = (secret, purpose, slug) => createHmac('sha256', secret).update(`${purpose}:${slug}`).digest('hex');

export function signLink({ kind, slug, email, role, ttlSeconds, secret = devAuthSecret() }) {
  const x = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = { k: kind, s: slug, e: email.trim().toLowerCase(), ...(role ? { r: role } : {}), n: randomBytes(16).toString('base64url'), x };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', derive(secret, 'link', slug)).update(body).digest('hex');
  return { token: `${body}.${sig}`, payload, expiresAt: new Date(x * 1000).toISOString().slice(0, 19).replace('T', ' ') };
}

export function tenants() {
  return JSON.parse(readFileSync(join(root, 'src', 'features', 'tenant', 'tenants.json'), 'utf8')).tenants;
}

/** Run a wrangler d1 command against a local tenant DB through tools/wr.mjs. Returns stdout. */
export function d1(binding, sql, { json = false } = {}) {
  const args = [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', binding, '--local', ...(json ? ['--json'] : []), '--command', sql];
  const res = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) throw new Error(`d1 ${binding} failed: ${(res.stdout ?? '').slice(-600)} ${(res.stderr ?? '').slice(-600)}`);
  return res.stdout ?? '';
}

/** First row of a SELECT as an object, or null. */
export function d1Row(binding, sql) {
  const out = d1(binding, sql, { json: true });
  return JSON.parse(out.slice(out.indexOf('[')))[0]?.results?.[0] ?? null;
}

/**
 * Issue an invite for a local tenant: sign it, record it in the tenant's auth_tokens, return the link.
 * Only emails and roles matching the strict patterns below reach the SQL string.
 */
export function issueInvite({ slug, email, role = 'owner', ttlSeconds = 7 * 24 * 3600 }) {
  const tenant = tenants().find((t) => t.slug === slug);
  if (!tenant) throw new Error(`No tenant "${slug}" in tenants.json`);
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) throw new Error('Bad email');
  if (!['owner', 'staff', 'platform'].includes(role)) throw new Error('Bad role');
  const { token, payload, expiresAt } = signLink({ kind: 'invite', slug, email, role, ttlSeconds });
  d1(
    tenant.dbBinding,
    `INSERT INTO auth_tokens (nonce, kind, email, role, issued_by, expires_at) VALUES ('${payload.n}', 'invite', '${payload.e}', '${role}', 'tools/issue-invite', '${expiresAt}')`,
  );
  return { url: `${tenant.canonicalOrigin}/admin/verify?token=${encodeURIComponent(token)}`, token, tenant };
}
