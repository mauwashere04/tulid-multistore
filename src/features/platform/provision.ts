/**
 * Create-a-store flow. Three recorded steps, each safe to run again:
 *
 *   validate   the id, name, owner, currency and hostname are acceptable and not already taken
 *   register   write the tenant, its hostname and its default settings in ONE D1 batch (src/features/tenant/provision.ts)
 *   invite     store the first owner's invitation (a signed link + a row in auth_tokens for the new store)
 *
 * Nothing is created on Cloudflare: the pooled database already holds every store, so a new store is rows. There is no
 * database to create, no migration to run, no binding to add and no redeploy, and therefore no account cap to check.
 *
 * A failure stops the flow at that step and the job keeps every earlier result. Running the job again resumes at the
 * first step that is not 'ok'. NOTHING is ever deleted or rolled back automatically. Pure and dependency-free (types
 * only), so tests and scripts can run the same engine.
 */
export const STEPS = ['validate', 'register', 'invite'] as const;
export type StepName = (typeof STEPS)[number];
export type StepStatus = 'pending' | 'ok' | 'failed' | 'blocked';

export interface StepRecord {
  name: StepName;
  status: StepStatus;
  at?: string;
  detail?: Record<string, unknown>;
  error?: string;
}

export interface StoreInput {
  slug: string;
  storeName: string;
  ownerEmail: string;
  currency: string;
  hostname: string;
  /** Normally derived from the hostname. */
  canonicalOrigin?: string;
  /** Ignored. The dashboard form still posts it; with one pooled database there is no account cap to simulate. */
  simulateD1?: number;
}

export type JobStatus = 'running' | 'done' | 'failed' | 'blocked';

export interface Job {
  id: string;
  createdAt: string;
  updatedAt: string;
  input: StoreInput;
  status: JobStatus;
  /** Kept for stored jobs and the dashboard form; no step waits for it any more. */
  acknowledged: boolean;
  steps: StepRecord[];
  /** Filled in as steps succeed. */
  result: { inviteUrl?: string; inviteNonce?: string };
  /** The step the flow stopped at, if any. */
  stoppedAt?: StepName;
}

export interface InviteRow {
  nonce: string;
  email: string;
  role: 'owner' | 'staff';
  issuedBy: string;
  expiresAt: string;
}

export interface EngineDeps {
  now: () => Date;
  /** Sign the first owner's invite for the new store. No database access: the row goes in via insertInvite. */
  signOwnerInvite(input: { slug: string; email: string; origin: string }): Promise<{ token: string; nonce: string; expiresAt: string }>;
  /** Write the tenant, hostname and default settings in one D1 batch. Must succeed again if that exact store exists. */
  registerStore(input: { slug: string; storeName: string; hostname: string; currency: string; origin: string }): Promise<void>;
  /** Store the first owner's invitation row in the new store. */
  insertInvite(slug: string, row: InviteRow): Promise<void>;
  /** Persist the job after every step. */
  save(job: Job): Promise<void>;
  /** Slugs and hostnames already served, to refuse a duplicate before anything is written. */
  taken?: { slugs: ReadonlySet<string>; hostnames: ReadonlySet<string> };
}

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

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
  return null;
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

/** Run (or resume) a job. Stops at the first step that fails and returns the saved job. */
export async function runJob(job: Job, deps: EngineDeps, opts: { acknowledge?: boolean } = {}): Promise<Job> {
  const input = job.input;
  if (opts.acknowledge) job.acknowledged = true;
  job.status = 'running';
  delete job.stoppedAt;

  const origin = input.canonicalOrigin ?? originFor(input.hostname);

  const record = async (step: StepRecord, patch: Partial<StepRecord>) => {
    Object.assign(step, patch, { at: deps.now().toISOString() });
    job.updatedAt = step.at!;
    await deps.save(job);
  };

  const steps: Record<StepName, (step: StepRecord) => Promise<void>> = {
    async validate() {
      const invalid = validateStoreInput(input, deps.taken);
      if (invalid) throw new StepFailure(invalid, { code: 'invalid_input' });
    },
    async register(step) {
      await deps.registerStore({
        slug: input.slug,
        storeName: input.storeName,
        hostname: input.hostname,
        currency: input.currency.toLowerCase(),
        origin,
      });
      step.detail = { host: input.hostname };
    },
    async invite(step) {
      const inv = await deps.signOwnerInvite({ slug: input.slug, email: input.ownerEmail, origin });
      await deps.insertInvite(input.slug, {
        nonce: inv.nonce,
        email: input.ownerEmail,
        role: 'owner',
        issuedBy: 'platform',
        expiresAt: inv.expiresAt,
      });
      job.result.inviteNonce = inv.nonce;
      job.result.inviteUrl = `${origin}/app/verify?token=${encodeURIComponent(inv.token)}`;
      step.detail = { email: input.ownerEmail, expiresAt: inv.expiresAt };
    },
  };

  for (const step of job.steps) {
    if (step.status === 'ok') continue;
    try {
      await steps[step.name](step);
      await record(step, { status: 'ok', error: undefined });
    } catch (err) {
      await record(step, {
        status: 'failed',
        error: fmt(err),
        detail: err instanceof StepFailure ? { ...step.detail, ...err.detail } : step.detail,
      });
      job.status = 'failed';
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

// No constructor parameter properties here: Node can run this file directly (type stripping).
class StepFailure extends Error {
  detail: Record<string, unknown>;
  constructor(message: string, detail: Record<string, unknown> = {}) {
    super(message);
    this.detail = detail;
  }
}
