import type { KVNamespace } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { audit, type Actor } from '../auth/audit';
import { randomNonce } from '../auth/hmac';
import { INVITE_LINK_TTL, issueLink, listPendingInvites, revokeLink, signLink, type PendingInvite } from '../auth/links';
import { captureLink, devCapture } from '../auth/delivery';
import { platformDb, tenantDb } from '../tenant/context';
import { readPlatformAudit, resumeStoreIn, setPlanIn, suspendStoreIn, writePlatformAudit, type PlatformAuditEntry } from './plans';
import { getPlatformEntry, listTenants, DEFAULT_SHARD, type TenantEntry } from '../tenant/registry';
import { provisionStore, setStoreHostname } from '../tenant/provision';
import { adminUrl, storeBaseUrl } from '../tenant/storeUrl';
import { getBaseOrigin } from '../../config/addressing';
import { getPlatformEmailProvider } from '../email';
import { deliverOwnerInvite, type InviteMailResult } from './inviteMail.ts';
import { D1_FREE_LIMIT } from './cap.ts';
import { issueJump } from './jump';
import { kvJobStore } from './jobs';
import {
  newJob,
  normalizeStoreInput,
  runJob,
  validateStoreFields,
  type EngineDeps,
  type Job,
  type StoreFieldErrors,
  type StoreInput,
} from './provision.ts';

/**
 * What the platform dashboard does, in one place: list stores, report the database, run the create-a-store job,
 * issue / resend / revoke owner invites, and start a jump. Everything here runs on the platform host, where there is
 * no tenant scope: a store's rows are reached only through a handle made for that one store.
 *
 * Stores live in the pooled database, so creating one writes registry rows (src/features/tenant/provision.ts). There
 * is no per-store database, binding or redeploy, and nothing for a provisioner to talk to.
 */
const kv = (): KVNamespace => (env as unknown as { PLATFORM_KV: KVNamespace }).PLATFORM_KV;
const sqlTime = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');

/** The name shown for the one database every store lives in. */
const POOL_DB_NAME = 'storepier-pool';

export const operatorActor = (email: string): Actor => ({ id: 0, email, role: 'platform' });

// ── platform audit trail (D1 platform_audit) ─────────────────────────────────────────────────────────────────
// The old KV history under 'platform:audit' is not copied.

export type { PlatformAuditEntry } from './plans';

export async function platformAudit(operator: string, action: string, target?: string | null, detail?: unknown): Promise<void> {
  await writePlatformAudit(platformDb(), operator, action, target ?? null, detail);
}

export async function recentPlatformAudit(limit = 15): Promise<PlatformAuditEntry[]> {
  return readPlatformAudit(platformDb(), limit);
}

export function setPlan(slug: string, plan: string, operator: string, reason?: string) {
  return setPlanIn(platformDb(), slug, plan, operator, reason);
}

export function suspendStore(slug: string, operator: string, reason?: string) {
  return suspendStoreIn(platformDb(), slug, operator, reason);
}

export function resumeStore(slug: string, operator: string) {
  return resumeStoreIn(platformDb(), slug, operator);
}

// ── stores ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StoreRow {
  /** The immutable store id. */
  slug: string;
  /** The public address in path mode: /s/<urlSlug>. Same as `slug` until a store is renamed. */
  urlSlug: string;
  /** Where the store's storefront is: its own domain, or <platform origin>/s/<urlSlug> for a slug-only store. */
  storeBaseUrl: string;
  hostnames: string[];
  status: string;
  currency: string;
  themeId: string;
  /** The shard (D1 binding) that holds the store's data: DB_POOL for every store today. */
  dbBinding: string;
  dbName: string;
  createdAt: string;
  origin: string;
  /** Every row comes from the registry now. 'mock' is kept only so the dashboard's comparison still type-checks. */
  source: 'registry' | 'mock';
  /** This Worker has the shard's binding, so the host is served and an invite can be written for the store. */
  served: boolean;
}

async function findTenant(slug: string): Promise<TenantEntry | undefined> {
  return (await listTenants(platformDb())).find((t) => t.id === slug);
}

export async function listStores(): Promise<StoreRow[]> {
  return (await listTenants(platformDb())).map<StoreRow>((t) => ({
    slug: t.id,
    urlSlug: t.urlSlug,
    storeBaseUrl: storeBaseUrl(t),
    hostnames: t.hostnames,
    status: t.status,
    currency: t.currency,
    themeId: t.themeId,
    dbBinding: t.shard,
    dbName: POOL_DB_NAME,
    createdAt: t.createdAt.slice(0, 10),
    origin: t.canonicalOrigin,
    source: 'registry',
    served: t.shard === DEFAULT_SHARD,
  }));
}

/** Account databases this app uses: the one pool, whatever the number of stores. */
export async function d1Used(): Promise<{ used: number; limit: number; names: string[] }> {
  return { used: 1, limit: D1_FREE_LIMIT, names: [POOL_DB_NAME] };
}

// ── create / resume ───────────────────────────────────────────────────────────────────────────────────────────

const jobStore = () => kvJobStore(kv());

/** Never write a bearer token to storage: the one-time invite URL is only returned to the operator. */
function withoutSecrets(job: Job): Job {
  const copy = structuredClone(job);
  delete copy.result.inviteUrl;
  return copy;
}

/**
 * Everything that is already spoken for: slugs (every store id, every current store address, every retired address that
 * still redirects) and hostnames (every store's, plus the platform's). The slug check in the database
 * (slugUnavailable, tenant/provision.ts) is the same rule; this set lets the pure engine refuse a duplicate first.
 */
async function takenNames(): Promise<{ slugs: Set<string>; hostnames: Set<string> }> {
  const stores = await listStores();
  const slugs = new Set(stores.flatMap((s) => [s.slug, s.urlSlug]));
  const retired = await platformDb()
    .prepare("SELECT old_slug FROM tenant_slug_history WHERE expires_at > datetime('now')")
    .all<{ old_slug: string }>();
  for (const r of retired.results ?? []) slugs.add(r.old_slug);
  const hostnames = new Set(stores.flatMap((s) => s.hostnames));
  getPlatformEntry()?.hostnames.forEach((h) => hostnames.add(h));
  const base = getBaseOrigin();
  if (base) hostnames.add(new URL(base).hostname);
  return { slugs, hostnames };
}

async function engineDeps(job: Job): Promise<EngineDeps> {
  const own = job.steps.find((s) => s.name === 'register')?.status === 'ok';
  const { slugs, hostnames } = await takenNames();
  if (own) {
    // This job's own earlier register step must not make it look like a duplicate of itself.
    slugs.delete(job.input.slug);
    if (job.input.hostname) hostnames.delete(job.input.hostname);
  }
  return {
    now: () => new Date(),
    taken: { slugs, hostnames },
    save: (j) => jobStore().save(withoutSecrets(j)),
    async registerStore(i) {
      try {
        await provisionStore({ id: i.slug, name: i.storeName, hostname: i.hostname, currency: i.currency, canonicalOrigin: i.origin });
      } catch (err) {
        // A crash between the batch and saving the job leaves the store written. That exact store counts as done.
        const existing = await findTenant(i.slug);
        if (!existing || existing.primaryHostname !== (i.hostname ?? '')) throw err;
      }
    },
    async insertInvite(slug, row) {
      await tenantDb({ id: slug, shard: DEFAULT_SHARD })
        .prepare(
          `INSERT INTO auth_tokens (tenant_id, nonce, kind, email, role, issued_by, expires_at)
           VALUES (:tenant, ?1, 'invite', ?2, ?3, ?4, ?5)`,
        )
        .bind(row.nonce, row.email, row.role, row.issuedBy, row.expiresAt)
        .run();
    },
    async signOwnerInvite({ slug, email }) {
      const x = Math.floor(Date.now() / 1000) + INVITE_LINK_TTL;
      const nonce = randomNonce();
      const token = await signLink({ k: 'invite', s: slug, e: email, r: 'owner', n: nonce, x });
      return { token, nonce, expiresAt: sqlTime(x) };
    },
    notifyOwnerInvite(input) {
      return deliverOwnerInvite(getPlatformEmailProvider(), input);
    },
  };
}

async function finish(job: Job, operator: string): Promise<Job> {
  await platformAudit(operator, `job_${job.status}`, job.input.slug, { job: job.id, stoppedAt: job.stoppedAt });
  if (job.status === 'done' && job.result.inviteUrl && devCapture()) {
    captureLink({ slug: job.input.slug, email: job.input.ownerEmail, kind: 'invite', url: job.result.inviteUrl });
  }
  return job;
}

/** A refused request: one message for the page's banner, and the same message per field for inline display. */
export interface Refused {
  error: string;
  fields?: StoreFieldErrors;
}

/**
 * Validate, record and run a new store job. The slug is required; the hostname is optional, and without one the
 * store is slug-only (reached at /s/<slug> on the platform host, whose origin is `platformOrigin`). A validation
 * error returns { error, fields } and records nothing.
 */
export async function createStore(raw: StoreInput, operator: string, platformOrigin = ''): Promise<{ job: Job } | Refused> {
  const normalized = normalizeStoreInput(raw);
  const input: StoreInput = normalized.hostname ? normalized : { ...normalized, canonicalOrigin: getBaseOrigin() || platformOrigin || undefined };
  const fields = validateStoreFields(input, await takenNames());
  const first = fields.slug ?? fields.storeName ?? fields.ownerEmail ?? fields.currency ?? fields.hostname;
  if (first) return { error: first, fields };
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const job = newJob(id, input, new Date());
  await jobStore().save(job);
  await platformAudit(operator, 'store_create_started', input.slug, { job: id });
  return { job: await finish(await runJob(job, await engineDeps(job)), operator) };
}

/** Run a stopped job again from its first step that is not ok. */
export async function resumeJob(id: string, operator: string, acknowledge: boolean): Promise<{ job: Job } | { error: string }> {
  const job = await jobStore().get(id);
  if (!job) return { error: 'No such job.' };
  if (job.status === 'done') return { job };
  await platformAudit(operator, acknowledge ? 'job_acknowledged' : 'job_resumed', job.input.slug, { job: id });
  return { job: await finish(await runJob(job, await engineDeps(job), { acknowledge }), operator) };
}

export const listJobs = () => jobStore().list(20);

// ── invitations ──────────────────────────────────────────────────────────────────────────────────────────────

export interface InviteRowView {
  nonce: string;
  email: string;
  role: string;
  expiresAt: string;
}

export async function listStoreInvites(row: StoreRow): Promise<InviteRowView[]> {
  const tenant = await findTenant(row.slug);
  if (!tenant) return [];
  return (await listPendingInvites(tenantDb(tenant))).map((i: PendingInvite) => ({ nonce: i.nonce, email: i.email, role: i.role ?? 'staff', expiresAt: i.expires_at }));
}

/** Revoke any pending owner invite for the address and issue a fresh one. Returns the link for the operator. */
export async function resendOwnerInvite(slug: string, email: string, operator: string, request?: Request): Promise<{ url: string; expiresAt: string; mailed: InviteMailResult } | { error: string }> {
  const addr = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || addr.length > 254) return { error: 'Owner email is not valid.' };
  const tenant = await findTenant(slug);
  if (!tenant) return { error: 'No such store.' };
  const actor = operatorActor(operator);
  const db = tenantDb(tenant);
  for (const i of await listPendingInvites(db)) if (i.email.toLowerCase() === addr && i.role === 'owner') await revokeLink(i.nonce, db);
  const link = await issueLink({ kind: 'invite', email: addr, role: 'owner', issuedBy: `platform:${operator}`, slug, db });
  // adminUrl: on the store's own domain, or <platform origin>/app/verify?...&store=<slug> for a slug-only store.
  const url = adminUrl(tenant, `/verify?token=${encodeURIComponent(link.token)}`, { absolute: true });
  await audit(actor, 'invite_issued', addr, { role: 'owner', via: 'platform' }, request, db);
  await platformAudit(operator, 'invite_resent', slug, { email: addr });
  if (devCapture()) captureLink({ slug, email: addr, kind: 'invite', url });
  const mailed = await deliverOwnerInvite(getPlatformEmailProvider(), { to: addr, url, storeName: tenant.name });
  return { url, expiresAt: link.expiresAt, mailed };
}

export async function revokeInvite(slug: string, nonce: string, operator: string, request?: Request): Promise<{ ok: boolean; error?: string }> {
  const tenant = await findTenant(slug);
  if (!tenant) return { ok: false, error: 'No such store.' };
  const db = tenantDb(tenant);
  const revoked = await revokeLink(nonce, db);
  if (revoked) {
    await audit(operatorActor(operator), 'invite_revoked', nonce, { via: 'platform' }, request, db);
    await platformAudit(operator, 'invite_revoked', slug, { nonce });
  }
  return { ok: revoked, error: revoked ? undefined : 'That invitation is already used, revoked or expired.' };
}

// ── one store, and its domain ─────────────────────────────────────────────────────────────────────────────────

/** One store's row for its /op page, or null. */
export async function getStore(slug: string): Promise<StoreRow | null> {
  return (await listStores()).find((s) => s.slug === slug) ?? null;
}

/**
 * Set, change or clear a store's domain ('' clears it). The same validation as at creation. `platformOrigin` is the
 * origin this operator page was served from, used for a store's links once it has no domain of its own.
 */
export async function updateStoreHostname(
  slug: string,
  hostname: string,
  operator: string,
  platformOrigin = '',
): Promise<{ from: string; to: string } | { error: string }> {
  try {
    const change = await setStoreHostname(slug, hostname, platformOrigin);
    await platformAudit(operator, change.to ? (change.from ? 'hostname_changed' : 'hostname_set') : 'hostname_cleared', slug, {
      from: change.from || null,
      to: change.to || null,
    });
    return { from: change.from, to: change.to };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

// ── jump ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Sign a 60-second, single-use, slug-bound token for `slug` and return the URL on that store's own host. */
export async function startJump(slug: string, operator: string): Promise<{ url: string } | { error: string }> {
  const tenant = await findTenant(slug);
  if (!tenant || tenant.status !== 'active') return { error: 'That store is not active in this registry.' };
  const j = await issueJump({
    slug,
    adminLink: (token) => adminUrl(tenant, `/jump?token=${encodeURIComponent(token)}`, { absolute: true }),
    operator,
    db: tenantDb(tenant),
  });
  await platformAudit(operator, 'jump_issued', slug, { nonce: j.nonce, expiresAt: j.expiresAt });
  return { url: j.url };
}
