import type { D1Database, KVNamespace } from '@cloudflare/workers-types';
import { env } from 'cloudflare:workers';
import { audit, type Actor } from '../auth/audit';
import { randomNonce } from '../auth/hmac';
import { INVITE_LINK_TTL, issueLink, listPendingInvites, revokeLink, signLink, type PendingInvite } from '../auth/links';
import { captureLink, devCapture } from '../auth/delivery';
import { getRegistry, tenantDatabase, type TenantEntry } from '../tenant/registry';
import { RealCloudflareProvisioner } from './cloudflareProvisioner.ts';
import { D1_FREE_LIMIT } from './cap.ts';
import { issueJump } from './jump';
import { kvJobStore } from './jobs';
import { MIGRATIONS } from './migrations';
import { emptyMockState, MockProvisioner, type MockState } from './mockProvisioner.ts';
import { newJob, runJob, validateStoreInput, type EngineDeps, type Job, type StoreInput } from './provision.ts';
import type { D1Info, Provisioner } from './provisioner.ts';

/**
 * What the platform dashboard does, in one place: list stores, count D1 databases, run the create-a-store job,
 * issue / resend / revoke owner invites, and start a jump. Everything here runs on the platform host, where there is
 * no tenant scope: a store's database is reached only through tenantDatabase(tenant, env) for that one store.
 *
 * In M1 the provisioner is always the MockProvisioner (state in PLATFORM_KV key mock:state). Dashboard-created
 * stores are therefore records, not served stores: serving a new store locally takes scripts/add-store.mjs, a build
 * and a restart (see M1-RESULTS.md).
 */
const kv = (): KVNamespace => (env as unknown as { PLATFORM_KV: KVNamespace }).PLATFORM_KV;
const flag = (name: string) => (env as unknown as Record<string, string | undefined>)[name];
const sqlTime = (unixSeconds: number) => new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
const placeholderId = (slug: string) => `00000000-0000-4000-8000-${[...slug].map((c) => c.charCodeAt(0).toString(16)).join('').padEnd(12, '0').slice(0, 12)}`;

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

// ── provisioner ──────────────────────────────────────────────────────────────────────────────────────────────

async function loadMockState(): Promise<MockState> {
  return ((await kv().get('mock:state', 'json')) as MockState | null) ?? emptyMockState();
}

/** The databases the mock "account" already holds: one per registry store plus PLATFORM_MOCK_EXTRA_D1 others. */
function baselineDatabases(): D1Info[] {
  const stores = getRegistry().tenants.map((t) => ({ name: `tulid-${t.slug}`, id: placeholderId(t.slug) }));
  const extra = Math.max(0, Math.min(20, Number(flag('PLATFORM_MOCK_EXTRA_D1') ?? 0) || 0));
  return [...stores, ...Array.from({ length: extra }, (_, i) => ({ name: `extra-${i + 1}`, id: placeholderId(`extra${i + 1}`) }))];
}

/**
 * The provisioner for this Worker. 'mock' (the default) is the only one that can run. 'cloudflare' constructs the
 * real one, whose constructor throws in M1, so choosing it surfaces that error and nothing else happens.
 */
export async function makeProvisioner(opts: { simulateD1?: number } = {}): Promise<Provisioner & { state?: MockState }> {
  const mode = flag('PLATFORM_PROVISIONER') ?? 'mock';
  if (mode === 'cloudflare') {
    return new RealCloudflareProvisioner({
      accountId: flag('CLOUDFLARE_ACCOUNT_ID') ?? '',
      scriptName: 'minshop',
      apiToken: flag('CLOUDFLARE_API_TOKEN') ?? '', // would be a Worker secret; never code, never D1
      registryJson: (add) => JSON.stringify({ tenants: [...getRegistry().tenants, add] }),
    });
  }
  if (mode !== 'mock') throw new Error(`Unknown PLATFORM_PROVISIONER "${mode}".`);
  const padTo = flag('BENCH_ENABLED') === '1' ? Math.max(0, Math.min(25, opts.simulateD1 ?? 0)) : 0;
  return new MockProvisioner({
    baseline: baselineDatabases(),
    padTo,
    state: await loadMockState(),
    persist: (s) => kv().put('mock:state', JSON.stringify(s)),
  });
}

// ── stores ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface StoreRow {
  slug: string;
  hostnames: string[];
  status: string;
  currency: string;
  themeId: string;
  dbBinding: string;
  dbName: string;
  createdAt: string;
  origin: string;
  /** 'registry' = in tenants.json / TENANTS_JSON; 'mock' = recorded by the mock provisioner only. */
  source: 'registry' | 'mock';
  /** This Worker has the D1 binding, so the host is served and an invite can be written to the store's database. */
  served: boolean;
}

function storeDb(tenant: TenantEntry): D1Database | null {
  try {
    return tenantDatabase(tenant, env as unknown as Record<string, unknown>);
  } catch {
    return null;
  }
}

export async function listStores(): Promise<StoreRow[]> {
  const reg = getRegistry().tenants.map<StoreRow>((t) => ({
    slug: t.slug,
    hostnames: t.hostnames,
    status: t.status,
    currency: t.currency,
    themeId: t.themeId,
    dbBinding: t.dbBinding,
    dbName: `tulid-${t.slug}`,
    createdAt: t.createdAt ?? '',
    origin: t.canonicalOrigin,
    source: 'registry',
    served: !!storeDb(t),
  }));
  const known = new Set(reg.map((r) => r.slug));
  const mock = (await loadMockState()).stores
    .filter((s) => !known.has(s.slug))
    .map<StoreRow>((s) => ({
      slug: s.slug,
      hostnames: s.hostnames,
      status: s.status,
      currency: s.currency,
      themeId: s.themeId,
      dbBinding: s.dbBinding,
      dbName: `tulid-${s.slug}`,
      createdAt: s.createdAt.slice(0, 10),
      origin: s.canonicalOrigin,
      source: 'mock',
      served: false,
    }));
  return [...reg, ...mock];
}

export async function d1Used(): Promise<{ used: number; limit: number; names: string[] }> {
  const dbs = await (await makeProvisioner()).listD1();
  return { used: dbs.length, limit: D1_FREE_LIMIT, names: dbs.map((d) => d.name) };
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
  const provisioner = await makeProvisioner({ simulateD1: job.input.simulateD1 });
  const stores = await listStores();
  const own = job.steps.find((s) => s.name === 'register')?.status === 'ok';
  const slugs = new Set(stores.map((s) => s.slug));
  const hostnames = new Set(stores.flatMap((s) => s.hostnames));
  getRegistry().platform?.hostnames.forEach((h) => hostnames.add(h));
  if (own) {
    // This job's own earlier register step must not make it look like a duplicate of itself.
    slugs.delete(job.input.slug);
    hostnames.delete(job.input.hostname);
  }
  return {
    provisioner,
    migrations: MIGRATIONS,
    now: () => new Date(),
    taken: { slugs, hostnames },
    save: (j) => jobStore().save(withoutSecrets(j)),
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
    hostnames: new Set([...stores.flatMap((s) => s.hostnames), ...(getRegistry().platform?.hostnames ?? [])]),
  });
  if (invalid) return { error: invalid };
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  const job = newJob(id, input, new Date());
  await jobStore().save(job);
  await platformAudit(operator, 'store_create_started', input.slug, { job: id });
  return { job: await finish(await runJob(job, await engineDeps(job)), operator) };
}

/** Run a stopped job again from its first step that is not ok. `acknowledge` accepts the 9th/10th-database warning. */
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
  if (row.source === 'mock') {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    return (await loadMockState()).invites
      .filter((i) => i.slug === row.slug && !i.revokedAt && i.expiresAt > now)
      .map((i) => ({ nonce: i.nonce, email: i.email, role: i.role, expiresAt: i.expiresAt }));
  }
  const tenant = getRegistry().tenants.find((t) => t.slug === row.slug);
  const db = tenant && storeDb(tenant);
  if (!db) return [];
  return (await listPendingInvites(db)).map((i: PendingInvite) => ({ nonce: i.nonce, email: i.email, role: i.role ?? 'staff', expiresAt: i.expires_at }));
}

/** Revoke any pending owner invite for the address and issue a fresh one. Returns the link for the operator. */
export async function resendOwnerInvite(slug: string, email: string, operator: string, request?: Request): Promise<{ url: string; expiresAt: string } | { error: string }> {
  const addr = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr) || addr.length > 254) return { error: 'Owner email is not valid.' };
  const row = (await listStores()).find((s) => s.slug === slug);
  if (!row) return { error: 'No such store.' };
  const actor = operatorActor(operator);
  let url: string;
  let expiresAt: string;

  if (row.source === 'mock') {
    const state = await loadMockState();
    const x = Math.floor(Date.now() / 1000) + INVITE_LINK_TTL;
    const nonce = randomNonce();
    for (const i of state.invites) if (i.slug === slug && i.email === addr && !i.revokedAt) i.revokedAt = new Date().toISOString();
    state.invites.push({ nonce, email: addr, role: 'owner', issuedBy: `platform:${operator}`, expiresAt: sqlTime(x), slug, dbId: state.dbs.find((d) => d.name === row.dbName)?.id ?? '' });
    await kv().put('mock:state', JSON.stringify(state));
    url = `${row.origin}/admin/verify?token=${encodeURIComponent(await signLink({ k: 'invite', s: slug, e: addr, r: 'owner', n: nonce, x }))}`;
    expiresAt = sqlTime(x);
  } else {
    const tenant = getRegistry().tenants.find((t) => t.slug === slug)!;
    const db = storeDb(tenant);
    if (!db) return { error: `This build has no D1 binding ${tenant.dbBinding}. Run scripts/add-store.mjs, rebuild and restart.` };
    for (const i of await listPendingInvites(db)) if (i.email.toLowerCase() === addr && i.role === 'owner') await revokeLink(i.nonce, db);
    const link = await issueLink({ kind: 'invite', email: addr, role: 'owner', issuedBy: `platform:${operator}`, slug, db });
    url = `${tenant.canonicalOrigin}/admin/verify?token=${encodeURIComponent(link.token)}`;
    expiresAt = link.expiresAt;
    await audit(actor, 'invite_issued', addr, { role: 'owner', via: 'platform' }, request, db);
  }
  await platformAudit(operator, 'invite_resent', slug, { email: addr });
  if (devCapture()) captureLink({ slug, email: addr, kind: 'invite', url });
  return { url, expiresAt };
}

export async function revokeInvite(slug: string, nonce: string, operator: string, request?: Request): Promise<{ ok: boolean; error?: string }> {
  const row = (await listStores()).find((s) => s.slug === slug);
  if (!row) return { ok: false, error: 'No such store.' };
  let revoked = false;
  if (row.source === 'mock') {
    const state = await loadMockState();
    const inv = state.invites.find((i) => i.slug === slug && i.nonce === nonce && !i.revokedAt);
    if (inv) {
      inv.revokedAt = new Date().toISOString();
      await kv().put('mock:state', JSON.stringify(state));
      revoked = true;
    }
  } else {
    const tenant = getRegistry().tenants.find((t) => t.slug === slug)!;
    const db = storeDb(tenant);
    if (!db) return { ok: false, error: 'This build has no D1 binding for that store.' };
    revoked = await revokeLink(nonce, db);
    if (revoked) await audit(operatorActor(operator), 'invite_revoked', nonce, { via: 'platform' }, request, db);
  }
  if (revoked) await platformAudit(operator, 'invite_revoked', slug, { nonce });
  return { ok: revoked, error: revoked ? undefined : 'That invitation is already used, revoked or expired.' };
}

// ── jump ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Sign a 60-second, single-use, slug-bound token for `slug` and return the URL on that store's own host. */
export async function startJump(slug: string, operator: string): Promise<{ url: string } | { error: string }> {
  const tenant = getRegistry().tenants.find((t) => t.slug === slug);
  if (!tenant || tenant.status !== 'active') return { error: 'That store is not active in this registry.' };
  const db = storeDb(tenant);
  if (!db) return { error: 'This build does not serve that store (no D1 binding). Nothing to jump into.' };
  const j = await issueJump({ slug, origin: tenant.canonicalOrigin, operator, db });
  await platformAudit(operator, 'jump_issued', slug, { nonce: j.nonce, expiresAt: j.expiresAt });
  return { url: j.url };
}
