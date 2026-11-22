// Node mirror of src/features/auth/links.ts + derive.ts, for local tools only (issue an invite without a mail
// provider). The Worker and this file must agree on: payload shape, base64url, and the per-store key
//   derive(AUTH_SECRET, "link:<slug>") = hex(HMAC-SHA256(AUTH_SECRET, "link:<slug>"))
//   token = base64url(JSON payload) + "." + hex(HMAC-SHA256(derivedHexString as UTF-8 key, base64url part))
// tools/auth-check.mjs proves they agree by having the running Worker accept an invite made here.
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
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

const sign = (key, body) => createHmac('sha256', key).update(body).digest('hex');
const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

/**
 * Mirror of src/features/platform/platformAuth.ts signPlatformSession, for tools/platform-check.mjs: forge a correctly
 * signed operator cookie with ANY role, version or expiry, to prove the dashboard answers 403 / redirects instead of
 * trusting the payload. (Only the check uses this; the Worker signs role "platform" only.)
 */
export function signPlatformCookie({ role = 'platform', email = 'operator@tulid.test', version = 1, ttlSeconds = 3600, secret = devAuthSecret() } = {}) {
  const body = enc({ s: '_platform', u: 0, r: role, v: version, x: Math.floor(Date.now() / 1000) + ttlSeconds, m: email });
  return `${body}.${sign(derive(secret, 'psession', '_platform'), body)}`;
}

/** The local pooled D1 file that holds auth_sessions. Never a remote database. */
function poolSqlite() {
  const dir = join(root, '.wrangler', 'state', 'v3', 'd1', 'miniflare-D1DatabaseObject');
  if (!existsSync(dir)) throw new Error('local D1 directory is missing');
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.sqlite') || name === 'metadata.sqlite') continue;
    const file = join(dir, name);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get();
      if (table) return file;
    } finally {
      db.close();
    }
  }
  throw new Error('local D1 has no auth_sessions table');
}

/**
 * Mint an admin session the Worker will accept. The cookie value is an opaque id. The row is inserted into the
 * local pooled database (auth_sessions), bound to this store. role, version, ttl and secret are ignored: expiry
 * lives on the row (7 days) and the email comes from admin_users.
 */
export function signSession({ slug, userId }) {
  const idNum = Number(userId);
  if (!Number.isInteger(idNum)) throw new Error(`signSession: userId must be an integer, got ${userId}`);
  const db = new DatabaseSync(poolSqlite());
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const row = db.prepare('SELECT email FROM admin_users WHERE tenant_id = ? AND id = ?').get(String(slug), idNum);
    if (!row?.email) throw new Error(`signSession: no admin user ${idNum} on ${slug}`);
    const id = randomBytes(32).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    db.prepare(
      `INSERT INTO auth_sessions (id, kind, email, purpose, active_tenant_id, via_platform, created_at, last_seen_at, absolute_expires_at)
       VALUES (?, 'admin', ?, 'session', ?, 0, ?, ?, ?)`,
    ).run(id, String(row.email), String(slug), now, now, now + 7 * 24 * 3600);
    return id;
  } finally {
    db.close();
  }
}

/** Mirror of src/features/platform/jump.ts signJump, for forging expired or foreign tokens in checks. */
export function signJumpToken({ slug, email = 'operator@tulid.test', ttlSeconds = 60, secret = devAuthSecret() }) {
  const body = enc({ k: 'jump', s: slug, e: email, n: randomBytes(16).toString('base64url'), x: Math.floor(Date.now() / 1000) + ttlSeconds });
  return `${body}.${sign(derive(secret, 'jump', slug), body)}`;
}

/** The local sample stores (tools/sample-tenants.json). The Worker never reads this file: it resolves stores from the registry. */
export function tenants() {
  return JSON.parse(readFileSync(join(root, 'tools', 'sample-tenants.json'), 'utf8')).tenants;
}

/** The one local database every store lives in. */
export const POOL = 'DB_POOL';

/** Run a wrangler d1 command against the LOCAL pooled database (DB_POOL) through tools/wr.mjs. Returns stdout. */
export function d1(sql, { json = false } = {}) {
  const args = [join(root, 'tools', 'wr.mjs'), 'd1', 'execute', POOL, '--local', ...(json ? ['--json'] : []), '--command', sql];
  const res = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) throw new Error(`d1 ${POOL} failed: ${(res.stdout ?? '').slice(-600)} ${(res.stderr ?? '').slice(-600)}`);
  return res.stdout ?? '';
}

/** First row of a SELECT against the pool as an object, or null. For registry (platform) tables and cross-store counts. */
export function poolRow(sql) {
  const out = d1(sql, { json: true });
  return JSON.parse(out.slice(out.indexOf('[')))[0]?.results?.[0] ?? null;
}

const TENANT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * First row of a SELECT scoped to one store, or null. `sql` names the store with the same `:tenant` token the Worker's
 * tenantDb uses (`WHERE tenant_id = :tenant AND ...`); it is replaced with the validated, quoted tenant id here.
 */
export function d1Row(tenantId, sql) {
  if (!TENANT_ID.test(tenantId)) throw new Error(`Bad tenant id ${JSON.stringify(tenantId)}`);
  if (!sql.includes(':tenant')) throw new Error('A tenant query must contain :tenant (WHERE tenant_id = :tenant).');
  return poolRow(sql.replaceAll(':tenant', `'${tenantId}'`));
}

/**
 * Issue an invite for a local store: sign it, record it in that store's auth_tokens (tenant_id = the store), and return
 * the link. The link is /app/verify on the store's canonical origin: its own hostname, or the platform host for a store
 * that has no hostname (the token names the store, so the shared /app can find it). Only emails and roles matching the
 * strict patterns below reach the SQL string.
 */
export function issueInvite({ slug, email, role = 'owner', ttlSeconds = 7 * 24 * 3600 }) {
  if (!TENANT_ID.test(slug)) throw new Error('Bad store id');
  const tenant = poolRow(`SELECT id, canonical_origin FROM tenants WHERE id = '${slug}'`);
  if (!tenant) throw new Error(`No store "${slug}" in the local registry (run: npm run db:seed, or scripts/add-store.mjs)`);
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) throw new Error('Bad email');
  if (!['owner', 'staff', 'platform'].includes(role)) throw new Error('Bad role');
  const { token, payload, expiresAt } = signLink({ kind: 'invite', slug, email, role, ttlSeconds });
  d1(
    `INSERT INTO auth_tokens (tenant_id, nonce, kind, email, role, issued_by, expires_at) VALUES ('${slug}', '${payload.n}', 'invite', '${payload.e}', '${role}', 'tools/issue-invite', '${expiresAt}')`,
  );
  return { url: `${tenant.canonical_origin}/app/verify?token=${encodeURIComponent(token)}`, token, tenant };
}
