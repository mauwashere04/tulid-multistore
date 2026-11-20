import { describe, expect, it } from 'vitest';
import {
  STEPS,
  newJob,
  normalizeStoreInput,
  runJob,
  validateStoreFields,
  validateStoreInput,
  type EngineDeps,
  type InviteRow,
  type Job,
  type StoreInput,
} from './provision';

/**
 * The /op "Add store" rules and the create-a-store engine, with no database: the slug is required, the domain is
 * optional, and a store without one is built for /s/<slug> on the platform host.
 */
const PLATFORM_ORIGIN = 'https://storepier.example.workers.dev';

const base: StoreInput = {
  slug: 'acme-mugs',
  storeName: 'Acme Mugs',
  ownerEmail: 'owner@example.com',
  currency: 'usd',
  hostname: '',
  canonicalOrigin: PLATFORM_ORIGIN,
};
const taken = { slugs: new Set(['alpha', 'beta-goods', 'old-name']), hostnames: new Set(['alpha.example.com']) };

describe('Add store: slug', () => {
  it('is required and must follow the address rules', () => {
    expect(validateStoreFields(base)).toEqual({});
    expect(validateStoreFields({ ...base, slug: '' }).slug).toMatch(/3 to 40/);
    expect(validateStoreFields({ ...base, slug: 'ab' }).slug).toMatch(/3 to 40/);
    expect(validateStoreFields({ ...base, slug: 'Acme' }).slug).toMatch(/lowercase/);
    expect(validateStoreFields({ ...base, slug: 'acme mugs' }).slug).toMatch(/lowercase/);
    expect(validateStoreFields({ ...base, slug: '-acme' }).slug).toMatch(/dash/);
    expect(validateStoreFields({ ...base, slug: 'acme-' }).slug).toMatch(/dash/);
  });

  it('refuses reserved words', () => {
    for (const slug of ['app', 'api', 'hooks', 'admin', 'platform', 'www', 'stores']) {
      expect(validateStoreFields({ ...base, slug }).slug, slug).toMatch(/reserved/);
    }
  });

  it('refuses a slug that is taken: a store, a renamed store, or an old address that still redirects', () => {
    for (const slug of ['alpha', 'beta-goods', 'old-name']) {
      expect(validateStoreFields({ ...base, slug }, taken).slug, slug).toMatch(/already taken/);
    }
    expect(validateStoreFields(base, taken)).toEqual({});
  });

  it('keeps the first message as the banner text', () => {
    expect(validateStoreInput({ ...base, slug: 'app' })).toMatch(/reserved/);
    expect(validateStoreInput(base)).toBeNull();
  });
});

describe('Add store: domain is optional', () => {
  it('may be empty (a slug-only store) or missing altogether', () => {
    expect(validateStoreFields({ ...base, hostname: '' })).toEqual({});
    expect(validateStoreFields({ ...base, hostname: undefined })).toEqual({});
  });

  it('needs the platform origin when there is no domain, since the store is canonical there', () => {
    expect(validateStoreFields({ ...base, hostname: '', canonicalOrigin: undefined }).hostname).toContain('platform origin');
    // With a domain the origin is derived from it.
    expect(validateStoreFields({ ...base, hostname: 'shop.example.com', canonicalOrigin: undefined })).toEqual({});
  });

  it('when given, must be a valid hostname that no other store uses', () => {
    expect(validateStoreFields({ ...base, hostname: 'shop.example.com' })).toEqual({});
    expect(validateStoreFields({ ...base, hostname: 'not a host' }).hostname).toMatch(/Domain/);
    expect(validateStoreFields({ ...base, hostname: 'Shop.Example.com' }).hostname).toMatch(/lowercase/);
    expect(validateStoreFields({ ...base, hostname: 'https://shop.example.com/' }).hostname).toMatch(/lowercase|Domain/);
    expect(validateStoreFields({ ...base, hostname: 'alpha.example.com' }, taken).hostname).toMatch(/already used/);
  });

  it('normalises what the form posts before it is validated', () => {
    const n = normalizeStoreInput({ ...base, slug: ' Acme-Mugs ', hostname: 'HTTPS://Shop.Example.com/', ownerEmail: ' Owner@Example.com ', currency: 'USD' });
    expect(n).toMatchObject({ slug: 'acme-mugs', hostname: 'shop.example.com', ownerEmail: 'owner@example.com', currency: 'usd' });
    expect(validateStoreFields(n)).toEqual({});
    expect(normalizeStoreInput(n)).toEqual(n);
  });

  it('reports every field it can, so the form can show each message next to its field', () => {
    const fields = validateStoreFields({ ...base, slug: 'App', storeName: '', ownerEmail: 'nope', currency: 'zz9', hostname: 'bad host' });
    expect(Object.keys(fields).sort()).toEqual(['currency', 'hostname', 'ownerEmail', 'slug', 'storeName']);
  });
});

// ── the engine ──────────────────────────────────────────────────────────────────────────────────────────────

function fakeDeps(over: Partial<EngineDeps> = {}): { deps: EngineDeps; registered: Array<Parameters<EngineDeps['registerStore']>[0]>; invites: Array<{ slug: string; row: InviteRow }> } {
  const registered: Array<Parameters<EngineDeps['registerStore']>[0]> = [];
  const invites: Array<{ slug: string; row: InviteRow }> = [];
  const deps: EngineDeps = {
    now: () => new Date('2026-11-19T10:00:00Z'),
    taken,
    save: async () => {},
    registerStore: async (i) => void registered.push(i),
    insertInvite: async (slug, row) => void invites.push({ slug, row }),
    signOwnerInvite: async () => ({ token: 'tok.en', nonce: 'n1', expiresAt: '2026-11-26 10:00:00' }),
    ...over,
  };
  return { deps, registered, invites };
}

async function run(input: StoreInput, over: Partial<EngineDeps> = {}): Promise<{ job: Job; registered: ReturnType<typeof fakeDeps>['registered'] }> {
  const { deps, registered } = fakeDeps(over);
  const job = await runJob(newJob('job1', normalizeStoreInput(input), new Date('2026-11-19T10:00:00Z')), deps);
  return { job, registered };
}

describe('the create-a-store engine', () => {
  it('creates a slug-only store: no hostname is registered, the platform origin is canonical, the invite link carries no store name', async () => {
    const { job, registered } = await run(base);
    expect(job.status).toBe('done');
    expect(job.steps.map((s) => s.status)).toEqual(STEPS.map(() => 'ok'));
    expect(registered).toHaveLength(1);
    expect(registered[0]).toMatchObject({ slug: 'acme-mugs', hostname: undefined, origin: PLATFORM_ORIGIN });
    // The signed token names the store; the URL does not (the platform host ignores ?store=).
    expect(job.result.inviteUrl).toBe(`${PLATFORM_ORIGIN}/app/verify?token=tok.en`);
    expect(job.result.inviteUrl).not.toContain('acme-mugs');
  });

  it('creates a store with a domain the way it always did: its own origin, and no ?store= on the invite either', async () => {
    const { job, registered } = await run({ ...base, hostname: 'shop.example.com', canonicalOrigin: undefined });
    expect(job.status).toBe('done');
    expect(registered[0]).toMatchObject({ hostname: 'shop.example.com', origin: 'https://shop.example.com' });
    expect(job.result.inviteUrl).toBe('https://shop.example.com/app/verify?token=tok.en');
  });

  it('stops at validate, writing nothing, when the slug is taken or reserved', async () => {
    for (const slug of ['alpha', 'admin']) {
      const { job, registered } = await run({ ...base, slug });
      expect(job.status, slug).toBe('failed');
      expect(job.stoppedAt).toBe('validate');
      expect(registered).toEqual([]);
    }
  });

  it('a slug-only job with no platform origin fails at validate instead of building a broken link', async () => {
    const { job, registered } = await run({ ...base, canonicalOrigin: undefined });
    expect(job.stoppedAt).toBe('validate');
    expect(job.steps.find((s) => s.name === 'validate')?.error).toContain('platform origin');
    expect(registered).toEqual([]);
  });

  it('resumes after a failed register without registering twice', async () => {
    let calls = 0;
    const { deps } = fakeDeps({
      registerStore: async () => {
        calls += 1;
        if (calls === 1) throw new Error('D1 unavailable');
      },
    });
    const job = newJob('job2', normalizeStoreInput(base), new Date('2026-11-19T10:00:00Z'));
    expect((await runJob(job, deps)).stoppedAt).toBe('register');
    expect((await runJob(job, deps)).status).toBe('done');
    expect(calls).toBe(2);
  });
});
