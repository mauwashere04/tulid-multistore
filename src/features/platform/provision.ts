import { checkD1Cap, type CapDecision } from './cap.ts';
import type { D1Info, MigrationFile, Provisioner } from './provisioner.ts';

/**
 * Create-a-store flow. Six recorded steps, each safe to run again:
 *
 *   cap_check   count ALL D1 databases on the account; refuse at 10, warn (needs acknowledgement) at the 9th and 10th
 *   create_d1   tulid-<slug>, location hint apac (reuses the database if an earlier run already made it)
 *   migrate     every migration not yet recorded in the database
 *   register    add the store to the platform registry as 'provisioning'
 *   redeploy    add the D1 binding + registry to the Worker; the registry entry becomes 'active'
 *   invite      store the first owner's invitation (a signed link + a row in the new database)
 *
 * A failure stops the flow at that step and the job keeps every earlier result. Running the job again resumes at the
 * first step that is not 'ok'. NOTHING is ever deleted or rolled back automatically: the Provisioner interface has no
 * delete method on purpose. Pure and dependency-free (the only imports are types and cap.ts), so Node can run the same
 * engine from scripts/add-store.mjs.
 */
export const STEPS = ['cap_check', 'create_d1', 'migrate', 'register', 'redeploy', 'invite'] as const;
export type StepName = (typeof STEPS)[number];
export type StepStatus = 'pending' | 'ok' | 'failed' | 'blocked';

export interface StepRecord {
  name: StepName;
  status: StepStatus;
  at?: string;
  detail?: Record<string, unknown>;
  error?: string;
}

/** Package theme installed on a new store until the owner publishes another. */
export const DEFAULT_THEME_ID = 'essentials';
const THEME_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface StoreInput {
  slug: string;
  storeName: string;
  ownerEmail: string;
  currency: string;
  hostname: string;
  /** Package theme id. Absent means essentials. */
  themeId?: string;
  /** Normally derived from the hostname. */
  canonicalOrigin?: string;
  /** Reuse an existing tulid-<slug> database instead of failing (recovery from a crash between create and record). */
  adoptExisting?: boolean;
  /** Local development only (the dashboard honours it under BENCH_ENABLED=1): pretend the account already holds this many D1 databases. */
  simulateD1?: number;
}

export type JobStatus = 'running' | 'done' | 'failed' | 'blocked';

export interface Job {
  id: string;
  createdAt: string;
  updatedAt: string;
  input: StoreInput;
  status: JobStatus;
  /** The operator accepted the "9th/10th database" warning. */
  acknowledged: boolean;
  steps: StepRecord[];
  /** Filled in as steps succeed. */
  result: { db?: D1Info; binding?: string; versionId?: string; inviteUrl?: string; inviteNonce?: string };
  /** The step the flow stopped at, if any. */
  stoppedAt?: StepName;
}

export interface EngineDeps {
  provisioner: Provisioner;
  migrations: MigrationFile[];
  now: () => Date;
  /** Sign the first owner's invite for the new store. No database access: the row goes in via provisioner.insertInvite. */
  signOwnerInvite(input: { slug: string; email: string; origin: string }): Promise<{ token: string; nonce: string; expiresAt: string }>;
  /** Persist the job after every step. */
  save(job: Job): Promise<void>;
  /** Slugs and hostnames already served, to refuse a duplicate before anything is created. */
  taken?: { slugs: ReadonlySet<string>; hostnames: ReadonlySet<string> };
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

export const dbNameFor = (slug: string) => `tulid-${slug}`;
export const bindingFor = (slug: string) => `DB_${slug.toUpperCase().replace(/-/g, '_')}`;

export function originFor(hostname: string, port = 8787): string {
  const local = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1';
  return local ? `http://${hostname}:${port}` : `https://${hostname}`;
}

/** Null when valid, else a message for the operator. */
export function validateStoreInput(input: StoreInput, taken?: EngineDeps['taken']): string | null {
  if (!SLUG.test(input.slug)) return 'Slug: 1 to 30 characters, lowercase letters, digits and dashes, not starting or ending with a dash.';
  if (input.slug === 'platform' || input.slug.startsWith('_')) return 'That slug is reserved.';
  if (taken?.slugs.has(input.slug)) return `A store with slug "${input.slug}" already exists.`;
  if (!input.storeName.trim() || input.storeName.length > 80) return 'Store name: 1 to 80 characters.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.ownerEmail) || input.ownerEmail.length > 254) return 'Owner email is not valid.';
  try {
    new Intl.NumberFormat('en-US', { style: 'currency', currency: input.currency.toUpperCase() });
  } catch {
    return 'Currency must be an ISO 4217 code such as usd or eur.';
  }
  if (input.hostname !== input.hostname.toLowerCase() || !HOSTNAME.test(input.hostname)) return 'Hostname: lowercase, no port, e.g. shop.example.com.';
  if (taken?.hostnames.has(input.hostname)) return `The hostname "${input.hostname}" is already used.`;
  if (input.themeId && !THEME_ID.test(input.themeId)) return 'Theme id: lowercase letters, digits and dashes.';
  return null;
}

/** The theme a new store is registered with. */
export function themeIdFor(input: StoreInput): string {
  return input.themeId && THEME_ID.test(input.themeId) ? input.themeId : DEFAULT_THEME_ID;
}

export function newJob(id: string, input: StoreInput, now: Date): Job {
  const at = now.toISOString();
  return {
    id,
    createdAt: at,
    updatedAt: at,
    input: { ...input, slug: input.slug, ownerEmail: input.ownerEmail.trim().toLowerCase() },
    status: 'running',
    acknowledged: false,
    steps: STEPS.map((name) => ({ name, status: 'pending' as StepStatus })),
    result: {},
  };
}

const fmt = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Run (or resume) a job. Stops at the first step that fails or is blocked and returns the saved job. */
export async function runJob(job: Job, deps: EngineDeps, opts: { acknowledge?: boolean } = {}): Promise<Job> {
  const { provisioner } = deps;
  const input = job.input;
  if (opts.acknowledge) job.acknowledged = true;
  job.status = 'running';
  delete job.stoppedAt;

  const origin = input.canonicalOrigin ?? originFor(input.hostname);
  const binding = bindingFor(input.slug);
  const dbName = dbNameFor(input.slug);

  const record = async (step: StepRecord, patch: Partial<StepRecord>) => {
    Object.assign(step, patch, { at: deps.now().toISOString() });
    job.updatedAt = step.at!;
    await deps.save(job);
  };

  const steps: Record<StepName, (step: StepRecord) => Promise<void>> = {
    async cap_check(step) {
      const invalid = validateStoreInput(input, deps.taken);
      if (invalid) throw new StepFailure(invalid, { code: 'invalid_input' });
      const dbs = await provisioner.listD1();
      const decision: CapDecision = checkD1Cap(dbs.length);
      if (decision.action === 'refuse') throw new StepFailure(decision.message, { code: 'd1_cap_reached', refused: true, existing: decision.existing });
      if (dbs.some((d) => d.name === dbName) && !input.adoptExisting) {
        throw new StepFailure(`A database named ${dbName} already exists on the account. Nothing was changed.`, { code: 'name_taken' });
      }
      if (decision.action === 'warn' && !job.acknowledged) {
        throw new StepBlocked(decision.message, { code: 'd1_cap_warning', existing: decision.existing, resulting: decision.resulting });
      }
      step.detail = { existing: decision.existing, resulting: decision.resulting, warned: decision.action === 'warn' };
    },
    async create_d1(step) {
      const dbs = await provisioner.listD1();
      const found = dbs.find((d) => d.name === dbName);
      const db = found ?? (await provisioner.createD1(dbName, 'apac'));
      job.result.db = db;
      job.result.binding = binding;
      step.detail = { id: db.id, name: db.name, reused: !!found, locationHint: 'apac' };
    },
    async migrate(step) {
      if (!job.result.db) throw new StepFailure('No database recorded; run create_d1 first.');
      const r = await provisioner.runMigrations(job.result.db, deps.migrations);
      step.detail = { applied: r.applied.length, skipped: r.skipped.length };
    },
    async register(step) {
      await provisioner.registerStore({
        slug: input.slug,
        hostnames: [input.hostname],
        dbBinding: binding,
        canonicalOrigin: origin,
        currency: input.currency.toLowerCase(),
        themeId: themeIdFor(input),
        status: 'provisioning',
        createdAt: job.createdAt,
      });
      step.detail = { binding, host: input.hostname };
    },
    async redeploy(step) {
      if (!job.result.db) throw new StepFailure('No database recorded; run create_d1 first.');
      const r = await provisioner.redeploy({ binding, db: job.result.db, slug: input.slug });
      job.result.versionId = r.versionId;
      step.detail = { versionId: r.versionId };
    },
    async invite(step) {
      if (!job.result.db) throw new StepFailure('No database recorded; run create_d1 first.');
      const inv = await deps.signOwnerInvite({ slug: input.slug, email: input.ownerEmail, origin });
      await provisioner.insertInvite(job.result.db, {
        nonce: inv.nonce,
        email: input.ownerEmail,
        role: 'owner',
        issuedBy: 'platform',
        expiresAt: inv.expiresAt,
      });
      job.result.inviteNonce = inv.nonce;
      job.result.inviteUrl = `${origin}/admin/verify?token=${encodeURIComponent(inv.token)}`;
      step.detail = { email: input.ownerEmail, expiresAt: inv.expiresAt };
    },
  };

  for (const step of job.steps) {
    if (step.status === 'ok') continue;
    try {
      await steps[step.name](step);
      await record(step, { status: 'ok', error: undefined });
    } catch (err) {
      const blocked = err instanceof StepBlocked;
      await record(step, {
        status: blocked ? 'blocked' : 'failed',
        error: fmt(err),
        detail: err instanceof StepFailure || blocked ? { ...step.detail, ...(err as StepFailure).detail } : step.detail,
      });
      job.status = blocked ? 'blocked' : 'failed';
      job.stoppedAt = step.name;
      await deps.save(job);
      return job;
    }
  }
  job.status = 'done';
  job.updatedAt = deps.now().toISOString();
  await deps.save(job);
  return job;
}

// No constructor parameter properties here: Node runs this file directly (type stripping) from scripts/add-store.mjs.
class StepFailure extends Error {
  detail: Record<string, unknown>;
  constructor(message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.detail = detail;
  }
}
class StepBlocked extends StepFailure {}
