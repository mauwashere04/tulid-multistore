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
import { normalizeHostnameInput, validateHostname, validateSlug } from '../../config/slugs.ts';
import { isActiveCurrency } from '../money/currencies.ts';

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
  /** The store's own domain. Optional: '' or missing makes a slug-only store, reached at /s/<slug> on the platform host. */
  hostname?: string;
  /** Normally derived from the hostname. A slug-only store needs it: the platform host's origin. */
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
  result: { inviteUrl?: string; inviteNonce?: string; inviteMail?: 'sent' | 'skipped' | 'failed' };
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
  registerStore(input: { slug: string; storeName: string; hostname?: string; currency: string; origin: string }): Promise<void>;
  /** Store the first owner's invitation row in the new store. */
  insertInvite(slug: string, row: InviteRow): Promise<void>;
  /** Persist the job after every step. */
  save(job: Job): Promise<void>;
  /**
   * Email the one-time owner link. Optional so the pure engine still runs in tests.
   * The caller owns the provider; this module does not import one.
   */
  notifyOwnerInvite?(input: { to: string; url: string; storeName: string }): Promise<'sent' | 'skipped' | 'failed'>;
  /**
   * Names already in use, to refuse a duplicate before anything is written. `slugs` holds every store id, every
   * current store address and every retired address that still redirects: all of them are unavailable as a slug.
   */
  taken?: { slugs: ReadonlySet<string>; hostnames: ReadonlySet<string> };
}

export function originFor(hostname: string, port = 8787): string {
  const local = hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1';
  return local ? `http://${hostname}:${port}` : `https://${hostname}`;
}

/** The form fields a validation message belongs to, so the page can show it next to the field. */
export type StoreField = 'slug' | 'storeName' | 'ownerEmail' | 'currency' | 'hostname';
export type StoreFieldErrors = Partial<Record<StoreField, string>>;

/** Tidy what the form posted: lowercase slug, bare lowercase hostname (or none), trimmed email. Idempotent. */
export function normalizeStoreInput(input: StoreInput): StoreInput {
  return {
    ...input,
    slug: input.slug.trim().toLowerCase(),
    storeName: input.storeName.trim(),
    ownerEmail: input.ownerEmail.trim().toLowerCase(),
    currency: input.currency.trim().toLowerCase(),
    hostname: normalizeHostnameInput(input.hostname),
  };
}

/**
 * Every problem with the input, keyed by field. Slug rules: lowercase a-z, 0-9 and dashes, 3 to 40 characters, no
 * leading or trailing dash, not a reserved word, not taken. The hostname is optional; when given it must be a valid,
 * unused hostname.
 */
export function validateStoreFields(input: StoreInput, taken?: EngineDeps['taken']): StoreFieldErrors {
  const errors: StoreFieldErrors = {};
  const slugError = validateSlug(input.slug);
  if (slugError) errors.slug = slugError;
  else if (taken?.slugs.has(input.slug)) errors.slug = `The store address "${input.slug}" is already taken. Choose another.`;
  if (!input.storeName.trim() || input.storeName.length > 80) errors.storeName = 'Store name: 1 to 80 characters.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.ownerEmail) || input.ownerEmail.length > 254) errors.ownerEmail = 'Owner email is not valid.';
  if (!isActiveCurrency(input.currency)) errors.currency = 'Currency must be an ISO 4217 code such as usd or eur.';
  const hostname = input.hostname ?? '';
  if (hostname !== '') {
    const hostError = hostname !== normalizeHostnameInput(hostname) ? 'Domain: lowercase, no https://, port or path.' : validateHostname(hostname);
    if (hostError) errors.hostname = hostError;
    else if (taken?.hostnames.has(hostname)) errors.hostname = `The domain "${hostname}" is already used by another store.`;
  } else if (!input.canonicalOrigin) {
    errors.hostname = 'A store without a domain needs the platform origin to build its links; it was not available.';
  }
  return errors;
}

/** Null when valid, else the first message for the operator. */
export function validateStoreInput(input: StoreInput, taken?: EngineDeps['taken']): string | null {
  const errors = validateStoreFields(input, taken);
  return errors.slug ?? errors.storeName ?? errors.ownerEmail ?? errors.currency ?? errors.hostname ?? null;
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

  // A store on its own domain is canonical there; a slug-only store is canonical on the platform host (canonicalOrigin).
  const hostname = input.hostname || undefined;
  const origin = input.canonicalOrigin ?? (hostname ? originFor(hostname) : '');

  const record = async (step: StepRecord, patch: Partial<StepRecord>) => {
    Object.assign(step, patch, { at: deps.now().toISOString() });
    job.updatedAt = step.at!;
    await deps.save(job);
  };

  const steps: Record<StepName, (step: StepRecord) => Promise<void>> = {
    async validate() {
      const invalid = validateStoreInput({ ...input, canonicalOrigin: origin || undefined }, deps.taken);
      if (invalid) throw new StepFailure(invalid, { code: 'invalid_input' });
    },
    async register(step) {
      await deps.registerStore({
        slug: input.slug,
        storeName: input.storeName,
        hostname,
        currency: input.currency.toLowerCase(),
        origin,
      });
      step.detail = hostname ? { host: hostname } : { host: null, address: `/s/${input.slug}` };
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
      // The same shape as adminUrl() in features/tenant/storeUrl.ts, which this pure module cannot import. No store name
      // in the URL in either mode: the signed token names the store, and the platform host does not read ?store=.
      job.result.inviteUrl = `${origin}/app/verify?token=${encodeURIComponent(inv.token)}`;
      if (deps.notifyOwnerInvite) {
        job.result.inviteMail = await deps.notifyOwnerInvite({
          to: input.ownerEmail,
          url: job.result.inviteUrl,
          storeName: input.storeName,
        });
      }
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
