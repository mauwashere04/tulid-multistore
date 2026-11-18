import type { KVNamespace } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { audit, type Actor } from '../auth/audit';
import { randomNonce } from '../auth/hmac';
import { INVITE_LINK_TTL, issueLink, listPendingInvites, revokeLink, signLink, type PendingInvite } from '../auth/links';
import { captureLink, devCapture } from '../auth/delivery';
import { platformDb, tenantDb } from '../tenant/context';
import { getPlatformEntry, listTenants, DEFAULT_SHARD, type TenantEntry } from '../tenant/registry';
import { provisionStore } from '../tenant/provision';
import { D1_FREE_LIMIT } from './cap.ts';
import { issueJump } from './jump';
import { kvJobStore } from './jobs';
import { newJob, runJob, validateStoreInput, type EngineDeps, type Job, type StoreInput } from './provision.ts';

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

// ── platform audit trail (KV; the platform has no database) ───────────────────────────────────────────────────

export interface PlatformAuditEntry {
  at: string;
  operator: string;
  action: string;
  target: string | null;
  detail?: unknown;
}

export async function platformAudit(operator: string, action: string, target?: string | null, detail?: unknown): Promise<void> {
  try {
    const list = ((await kv().get('platform:audit', 'json')) as PlatformAuditEntry[] | null) ?? [];
    list.unshift({ at: new Date().toISOString(), operator, action, target: target ?? null, ...(detail === undefined ? {} : { detail }) });
    await kv().put('platform:audit', JSON.stringify(list.slice(0, 100)));
  } catch (err) {
    console.error('platform audit write failed:', action, err instanceof Error ? err.message : err);
  }
}

export async function recentPlatformAudit(limit = 15): Promise<PlatformAuditEntry[]> {
  return (((await kv().get('platform:audit', 'json')) as PlatformAuditEntry[] | null) ?? []).slice(0, limit);
}

// ── stores ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StoreRow {
  slug: string;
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

async function engineDeps(job: Job): Promise<EngineDeps> {
  const stores = await listStores();
  const own = job.steps.find((s) => s.name === 'register')?.status === 'ok';
  const slugs = new Set(stores.map((s) => s.slug));
  const hostnames = new Set(stores.flatMap((s) => s.hostnames));
  getPlatformEntry()?.hostnames.forEach((h) => hostnames.add(h));
  if (own) {
    // This job's own earlier register step must not make it look like a duplicate of itself.
    slugs.delete(job.input.slug);
    hostnames.delete(job.input.hostname);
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
        if (!existing || existing.primaryHostname !== i.hostname) throw err;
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
  };
}

async function finish(job: Job, operator: string): Promise<Job> {
  await platformAudit(operator, `job_${job.status}`, job.input.slug, { job: job.id, stoppedAt: job.stoppedAt });
  if (job.status === 'done' && job.result.inviteUrl && devCapture()) {
    captureLink({ slug: job.input.slug, email: job.input.ownerEmail, kind: 'invite', url: job.result.inviteUrl });
  }
  return job;
}

/** Validate, record and run a new store job. A validation error returns { error } and records nothing. */
export async function createStore(input: StoreInput, operator: string): Promise<{ job: Job } | { error: string }> {
  const stores = await listStores();
  const invalid = validateStoreInput(input, {
    slugs: new Set(stores.map((s) => s.slug)),
    hostnames: new Set([...stores.flatMap((s) => s.hostnames), ...(getPlatformEntry()?.hostnames ?? [])]),
  });
  if (invalid) return { error: invalid };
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
export async function resendOwnerInvite(slug: string, email: string, operator: string, request?: Request): Promise<{ url: string; expiresAt: string } | { error: string }> {
  const addr = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || addr.length > 254) return { error: 'Owner email is not valid.' };
  const tenant = await findTenant(slug);
  if (!tenant) return { error: 'No such store.' };
  const actor = operatorActor(operator);
  const db = tenantDb(tenant);
  for (const i of await listPendingInvites(db)) if (i.email.toLowerCase() === addr && i.role === 'owner') await revokeLink(i.nonce, db);
  const link = await issueLink({ kind: 'invite', email: addr, role: 'owner', issuedBy: `platform:${operator}`, slug, db });
  const url = `${tenant.canonicalOrigin}/app/verify?token=${encodeURIComponent(link.token)}`;
  await audit(actor, 'invite_issued', addr, { role: 'owner', via: 'platform' }, request, db);
  await platformAudit(operator, 'invite_resent', slug, { email: addr });
  if (devCapture()) captureLink({ slug, email: addr, kind: 'invite', url });
  return { url, expiresAt: link.expiresAt };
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

// ── jump ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Sign a 60-second, single-use, slug-bound token for `slug` and return the URL on that store's own host. */
export async function startJump(slug: string, operator: string): Promise<{ url: string } | { error: string }> {
  const tenant = await findTenant(slug);
  if (!tenant || tenant.status !== 'active') return { error: 'That store is not active in this registry.' };
  const j = await issueJump({ slug, origin: tenant.canonicalOrigin, operator, db: tenantDb(tenant) });
  await platformAudit(operator, 'jump_issued', slug, { nonce: j.nonce, expiresAt: j.expiresAt });
  return { url: j.url };
}
