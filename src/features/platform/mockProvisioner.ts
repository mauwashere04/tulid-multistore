import type { D1Info, InviteRow, MigrationFile, Provisioner, StoreRegistration } from './provisioner.ts';

/**
 * In-memory Provisioner for tests and the local dashboard. It never touches Cloudflare, the filesystem or a real
 * database: "creating a D1" adds a record, "migrating" records file names, "redeploying" marks the store active.
 *
 * - `state` is plain JSON, so the dashboard can keep it in PLATFORM_KV between requests (`persist`) and tests can
 *   inspect it.
 * - `failOn` injects failures: { create_d1: 1 } fails the first create_d1 call and then works, to exercise resume.
 * - `calls` is the ordered call log (what the tests assert on, e.g. "createD1 was never called at 10 databases").
 * - There is no delete method on the Provisioner interface, so nothing here can remove a database either.
 */
export type MockOp = 'listD1' | 'createD1' | 'runMigrations' | 'registerStore' | 'redeploy' | 'insertInvite';

export interface MockState {
  dbs: D1Info[];
  /** Stores this provisioner registered (the real registry is TENANTS_JSON / tenants.json). */
  stores: StoreRegistration[];
  /** Applied migration names per database id. */
  migrated: Record<string, string[]>;
  invites: Array<InviteRow & { slug: string; dbId: string; revokedAt?: string }>;
  /** Owner email written with the invite. Same row the real provisioner inserts into store_owner. */
  owners: Array<{ email: string; slug: string; dbId: string }>;
  deploys: Array<{ versionId: string; binding: string; slug: string; dbId: string }>;
}

export const emptyMockState = (): MockState => ({ dbs: [], stores: [], migrated: {}, invites: [], owners: [], deploys: [] });

export interface MockOptions {
  /** Databases that already exist on the "account" (for example the demo, control and backup databases). */
  baseline?: D1Info[];
  /** Pad listD1() with placeholder databases up to this total (local dashboard simulation of 8, 9 and 10). */
  padTo?: number;
  /** Fail the first N calls of an operation, then succeed. */
  failOn?: Partial<Record<MockOp, number>>;
  state?: MockState;
  /** Called after every operation that changes state. */
  persist?: (state: MockState) => Promise<void> | void;
}

export class MockProvisioner implements Provisioner {
  readonly kind = 'mock' as const;
  readonly state: MockState;
  readonly calls: Array<{ op: MockOp; args: unknown[] }> = [];
  private readonly baseline: D1Info[];
  private readonly padTo: number;
  private readonly failures: Partial<Record<MockOp, number>>;
  private readonly persist?: MockOptions['persist'];

  constructor(opts: MockOptions = {}) {
    this.state = opts.state ?? emptyMockState();
    if (!Array.isArray(this.state.owners)) this.state.owners = [];
    this.baseline = opts.baseline ?? [];
    this.padTo = opts.padTo ?? 0;
    this.failures = { ...(opts.failOn ?? {}) };
    this.persist = opts.persist;
  }

  /** How many times an operation was called. */
  count(op: MockOp): number {
    return this.calls.filter((c) => c.op === op).length;
  }

  private begin(op: MockOp, args: unknown[]): void {
    this.calls.push({ op, args });
    const left = this.failures[op] ?? 0;
    if (left > 0) {
      this.failures[op] = left - 1;
      throw new Error(`injected failure in ${op}`);
    }
  }

  private async save(): Promise<void> {
    await this.persist?.(this.state);
  }

  async listD1(): Promise<D1Info[]> {
    this.begin('listD1', []);
    const seen = new Set<string>();
    const real = [...this.baseline, ...this.state.dbs].filter((d) => (seen.has(d.name) ? false : (seen.add(d.name), true)));
    const pad: D1Info[] = [];
    for (let i = real.length; i < this.padTo; i++) pad.push({ name: `simulated-${i + 1}`, id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}` });
    return [...real, ...pad];
  }

  async createD1(name: string, locationHint: string): Promise<D1Info> {
    this.begin('createD1', [name, locationHint]);
    if (this.baseline.some((d) => d.name === name) || this.state.dbs.some((d) => d.name === name)) {
      throw new Error(`database ${name} already exists`);
    }
    const n = this.state.dbs.length + 1;
    const db: D1Info = { name, id: `00000000-0000-4000-8000-${(0xd0000 + n).toString(16).padStart(12, '0')}` };
    this.state.dbs.push(db);
    await this.save();
    return db;
  }

  async runMigrations(db: D1Info, migrations: MigrationFile[]): Promise<{ applied: string[]; skipped: string[] }> {
    this.begin('runMigrations', [db.name, migrations.length]);
    const done = new Set(this.state.migrated[db.id] ?? []);
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const m of migrations) {
      if (done.has(m.name)) skipped.push(m.name);
      else {
        done.add(m.name);
        applied.push(m.name);
      }
    }
    this.state.migrated[db.id] = [...done];
    await this.save();
    return { applied, skipped };
  }

  async registerStore(entry: StoreRegistration): Promise<void> {
    this.begin('registerStore', [entry.slug]);
    const at = this.state.stores.findIndex((s) => s.slug === entry.slug);
    // Re-registering keeps whatever status a later step already set ('active' stays 'active').
    if (at >= 0) this.state.stores[at] = { ...entry, status: this.state.stores[at].status };
    else this.state.stores.push(entry);
    await this.save();
  }

  async redeploy(opts: { binding: string; db: D1Info; slug: string }): Promise<{ versionId: string }> {
    this.begin('redeploy', [opts.slug, opts.binding]);
    const versionId = `mock-version-${this.state.deploys.length + 1}`;
    this.state.deploys.push({ versionId, binding: opts.binding, slug: opts.slug, dbId: opts.db.id });
    const store = this.state.stores.find((s) => s.slug === opts.slug);
    if (store) store.status = 'active';
    await this.save();
    return { versionId };
  }

  async insertInvite(db: D1Info, row: InviteRow): Promise<void> {
    this.begin('insertInvite', [db.name, row.email]);
    // Databases are named tulid-<slug>, so the slug is recoverable from the name.
    const slug = db.name.replace(/^tulid-/, '');
    this.state.invites.push({ ...row, slug, dbId: db.id });
    this.state.owners.push({ email: row.email, slug, dbId: db.id });
    await this.save();
  }
}
