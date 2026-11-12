import { describe, expect, it } from 'vitest';
import { checkD1Cap } from './cap.ts';
import { RealCloudflareProvisioner, ENDPOINTS } from './cloudflareProvisioner.ts';
import { memoryJobStore } from './jobs.ts';
import { MockProvisioner, type MockOp } from './mockProvisioner.ts';
import { bindingFor, dbNameFor, DEFAULT_THEME_ID, newJob, originFor, runJob, STEPS, themeIdFor, validateStoreInput, type EngineDeps, type Job, type StoreInput } from './provision.ts';
import type { D1Info } from './provisioner.ts';

const input: StoreInput = {
  slug: 'gamma',
  storeName: 'Gamma Store',
  ownerEmail: 'Owner@Gamma.test',
  currency: 'usd',
  hostname: 'gamma.localhost',
};

const dbs = (n: number): D1Info[] => Array.from({ length: n }, (_, i) => ({ name: `existing-${i + 1}`, id: `id-${i + 1}` }));
const MIGRATIONS = [
  { name: '0001_a.sql', sql: 'select 1;' },
  { name: '0002_b.sql', sql: 'select 2;' },
];

function setup(existing: number, failOn: Partial<Record<MockOp, number>> = {}) {
  const provisioner = new MockProvisioner({ baseline: dbs(existing), failOn });
  const saved: Job[] = [];
  const deps: EngineDeps = {
    provisioner,
    migrations: MIGRATIONS,
    now: () => new Date('2026-11-12T00:00:00Z'),
    save: async (j) => void saved.push(structuredClone(j)),
    signOwnerInvite: async ({ slug, email }) => ({ token: `tok.${slug}.${email}`, nonce: 'nonce-1', expiresAt: '2026-11-19 00:00:00' }),
  };
  return { provisioner, deps, saved, job: newJob('job1', input, new Date('2026-11-12T00:00:00Z')) };
}

const statuses = (job: Job) => Object.fromEntries(job.steps.map((s) => [s.name, s.status]));

describe('default theme', () => {
  it('registers essentials when the operator does not choose one', () => {
    expect(themeIdFor(input)).toBe(DEFAULT_THEME_ID);
    expect(themeIdFor({ ...input, themeId: 'essentials-fork' })).toBe('essentials-fork');
  });

  it('rejects a theme id that is not a slug', () => {
    expect(validateStoreInput({ ...input, themeId: 'Not A Theme' })).toMatch(/Theme id/);
  });
});

describe('checkD1Cap (pure rule)', () => {
  it.each([
    [0, 'allow'],
    [7, 'allow'],
    [8, 'warn'],
    [9, 'warn'],
    [10, 'refuse'],
    [11, 'refuse'],
  ])('%i existing databases -> %s', (existing, action) => {
    expect(checkD1Cap(existing).action).toBe(action);
  });

  it('8 existing: the new database is the 9th; 9 existing: the 10th and last free slot', () => {
    expect(checkD1Cap(8)).toMatchObject({ resulting: 9 });
    expect(checkD1Cap(9)).toMatchObject({ resulting: 10 });
    expect((checkD1Cap(9) as { message: string }).message).toContain('last free slot');
  });
});

describe('create-a-store flow with 8, 9 and 10 existing databases', () => {
  it('8 existing: stops BEFORE creating anything until the warning is acknowledged, then completes as the 9th database', async () => {
    const { provisioner, deps, job } = setup(8);
    const first = await runJob(job, deps);
    expect(first.status).toBe('blocked');
    expect(first.stoppedAt).toBe('cap_check');
    expect(first.steps[0].error).toContain('database 9 of 10');
    expect(provisioner.count('createD1')).toBe(0);

    const second = await runJob(first, deps, { acknowledge: true });
    expect(second.status).toBe('done');
    expect(provisioner.count('createD1')).toBe(1);
    expect((await provisioner.listD1()).length).toBe(9);
  });

  it('9 existing: same acknowledgement, and the new database is the 10th', async () => {
    const { provisioner, deps, job } = setup(9);
    const first = await runJob(job, deps);
    expect(first.status).toBe('blocked');
    expect(first.steps[0].error).toContain('last free slot');
    expect(provisioner.count('createD1')).toBe(0);
    const second = await runJob(first, deps, { acknowledge: true });
    expect(second.status).toBe('done');
    expect((await provisioner.listD1()).length).toBe(10);
  });

  it('10 existing: refused, createD1 is never called, and acknowledging does not help', async () => {
    const { provisioner, deps, job } = setup(10);
    const first = await runJob(job, deps);
    expect(first.status).toBe('failed');
    expect(first.stoppedAt).toBe('cap_check');
    expect(first.steps[0].error).toContain('Nothing was created');
    expect(first.steps[0].detail).toMatchObject({ code: 'd1_cap_reached', refused: true, existing: 10 });
    const again = await runJob(first, deps, { acknowledge: true });
    expect(again.status).toBe('failed');
    expect(provisioner.count('createD1')).toBe(0);
    expect(provisioner.count('runMigrations')).toBe(0);
    expect(provisioner.count('registerStore')).toBe(0);
    expect(provisioner.count('redeploy')).toBe(0);
    expect(provisioner.count('insertInvite')).toBe(0);
    expect((await provisioner.listD1()).length).toBe(10);
  });

  it('7 existing: no warning, runs straight through', async () => {
    const { deps, job } = setup(7);
    expect((await runJob(job, deps)).status).toBe('done');
  });

  it('counts every database on the account, not only stores (demo, control and backup count)', async () => {
    const { provisioner, deps, job } = setup(0);
    const p = new MockProvisioner({ baseline: [{ name: 'demo', id: 'd' }, { name: 'control', id: 'c' }, { name: 'backup', id: 'b' }], padTo: 10 });
    expect((await p.listD1()).length).toBe(10);
    const refused = await runJob(job, { ...deps, provisioner: p });
    expect(refused.status).toBe('failed');
    expect(p.count('createD1')).toBe(0);
    expect(provisioner.count('createD1')).toBe(0);
  });
});

describe('steps are recorded, resumable, and nothing is deleted', () => {
  it('a full run records all six steps in order and returns the invite link', async () => {
    const { provisioner, deps, saved, job } = setup(2);
    const done = await runJob(job, deps);
    expect(done.status).toBe('done');
    expect(done.steps.map((s) => s.name)).toEqual([...STEPS]);
    expect(Object.values(statuses(done)).every((s) => s === 'ok')).toBe(true);
    expect(provisioner.calls.map((c) => c.op).filter((o) => o !== 'listD1')).toEqual(['createD1', 'runMigrations', 'registerStore', 'redeploy', 'insertInvite']);
    expect(provisioner.calls.find((c) => c.op === 'createD1')?.args).toEqual(['tulid-gamma', 'apac']);
    expect(provisioner.state.migrated[done.result.db!.id]).toEqual(['0001_a.sql', '0002_b.sql']);
    expect(provisioner.state.stores[0]).toMatchObject({ slug: 'gamma', status: 'active', dbBinding: 'DB_GAMMA', hostnames: ['gamma.localhost'], canonicalOrigin: 'http://gamma.localhost:8787', themeId: 'essentials' });
    expect(provisioner.state.invites[0]).toMatchObject({ email: 'owner@gamma.test', role: 'owner', slug: 'gamma' });
    expect(provisioner.state.owners).toEqual([{ email: 'owner@gamma.test', slug: 'gamma', dbId: done.result.db!.id }]);
    expect(done.result.inviteUrl).toContain('http://gamma.localhost:8787/admin/verify?token=');
    expect(saved.length).toBeGreaterThanOrEqual(6); // saved after every step
  });

  it.each(STEPS.slice(1))('a failure at %s stops there, keeps earlier results, and resuming finishes without redoing them', async (step) => {
    const op: Record<string, MockOp> = { create_d1: 'createD1', migrate: 'runMigrations', register: 'registerStore', redeploy: 'redeploy', invite: 'insertInvite' };
    const { provisioner, deps, job } = setup(2, { [op[step]]: 1 });
    const stopped = await runJob(job, deps);
    expect(stopped.status).toBe('failed');
    expect(stopped.stoppedAt).toBe(step);
    const idx = STEPS.indexOf(step);
    stopped.steps.forEach((s, i) => expect(s.status).toBe(i < idx ? 'ok' : i === idx ? 'failed' : 'pending'));
    expect(stopped.steps[idx].error).toContain(`injected failure in ${op[step]}`);

    const createdBefore = provisioner.count('createD1');
    const resumed = await runJob(stopped, deps);
    expect(resumed.status).toBe('done');
    // Steps that had already succeeded are not run again; the database exists exactly once.
    expect(provisioner.count('createD1')).toBe(step === 'create_d1' ? createdBefore + 1 : createdBefore);
    expect(provisioner.state.dbs.filter((d) => d.name === 'tulid-gamma')).toHaveLength(1);
  });

  it('a crash after the database was created but before it was recorded adopts it instead of failing or duplicating', async () => {
    const { provisioner, deps, job } = setup(2);
    await provisioner.createD1('tulid-gamma', 'apac'); // created by an earlier, interrupted run
    const done = await runJob(job, deps, {});
    // cap_check refuses to guess: a name collision stops the flow unless the operator opted in.
    expect(done.status).toBe('failed');
    expect(done.steps[0].detail).toMatchObject({ code: 'name_taken' });
    job.input.adoptExisting = true;
    const adopted = await runJob(job, deps);
    expect(adopted.status).toBe('done');
    expect(adopted.steps[1].detail).toMatchObject({ reused: true });
    expect(provisioner.state.dbs.filter((d) => d.name === 'tulid-gamma')).toHaveLength(1);
  });

  it('the Provisioner interface has no delete or rollback: a failed job leaves its database in place', async () => {
    const { provisioner, deps, job } = setup(2, { registerStore: 1 });
    const stopped = await runJob(job, deps);
    expect(stopped.stoppedAt).toBe('register');
    expect(provisioner.state.dbs).toHaveLength(1);
    expect(Object.getOwnPropertyNames(MockProvisioner.prototype).filter((n) => /delete|remove|drop|rollback|destroy/i.test(n))).toEqual([]);
    expect(Object.getOwnPropertyNames(RealCloudflareProvisioner.prototype).filter((n) => /delete|remove|drop|rollback|destroy/i.test(n))).toEqual([]);
  });

  it('refuses a duplicate slug or hostname before creating anything', async () => {
    const { provisioner, deps, job } = setup(2);
    deps.taken = { slugs: new Set(['gamma']), hostnames: new Set() };
    const res = await runJob(job, deps);
    expect(res.status).toBe('failed');
    expect(res.steps[0].error).toContain('already exists');
    expect(provisioner.count('createD1')).toBe(0);
  });

  it('job state survives a store round trip (what the dashboard keeps in KV)', async () => {
    const { deps, job } = setup(2);
    const store = memoryJobStore();
    deps.save = (j) => store.save(j);
    await runJob(job, deps);
    const loaded = await store.get('job1');
    expect(loaded?.status).toBe('done');
    expect((await store.list())[0].id).toBe('job1');
  });
});

describe('input validation and naming', () => {
  const bad = (patch: Partial<StoreInput>) => validateStoreInput({ ...input, ...patch });
  it('accepts a normal store', () => expect(validateStoreInput(input)).toBeNull());
  it.each([
    [{ slug: 'Gamma' }],
    [{ slug: '-gamma' }],
    [{ slug: 'gamma-' }],
    [{ slug: 'a'.repeat(31) }],
    [{ slug: 'platform' }],
    [{ slug: '_platform' }],
    [{ storeName: '' }],
    [{ ownerEmail: 'nope' }],
    [{ currency: 'zz9' }],
    [{ hostname: 'Gamma.localhost' }],
    [{ hostname: 'gamma.localhost:8787' }],
    [{ hostname: 'has space.test' }],
  ])('rejects %j', (patch) => expect(bad(patch as Partial<StoreInput>)).not.toBeNull());

  it('names follow the plan: tulid-<slug>, DB_<SLUG>, https for real hosts, http for localhost', () => {
    expect(dbNameFor('gamma')).toBe('tulid-gamma');
    expect(bindingFor('my-shop')).toBe('DB_MY_SHOP');
    expect(originFor('shop.example.com')).toBe('https://shop.example.com');
    expect(originFor('gamma.localhost')).toBe('http://gamma.localhost:8787');
  });
});

describe('RealCloudflareProvisioner is never usable in M1', () => {
  it('its constructor throws, so it cannot be built or called', () => {
    expect(
      () => new RealCloudflareProvisioner({ accountId: 'a', scriptName: 's', apiToken: 'secret-token', registryJson: () => '{}', fetch: () => { throw new Error('network must not be touched'); } }),
    ).toThrow(/disabled in M1/);
  });

  it('every endpoint shape is marked unverified', () => {
    expect(Object.values(ENDPOINTS).every((e) => e.verified === false)).toBe(true);
    expect(Object.keys(ENDPOINTS)).toEqual(['listD1', 'createD1', 'runMigrations', 'getScriptSettings', 'patchScriptSettings']);
  });
});
