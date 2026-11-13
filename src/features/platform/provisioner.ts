/**
 * The seam between "create a store" logic and whatever actually creates databases and deploys. Three
 * implementations exist:
 *   MockProvisioner            in memory; tests and the local dashboard (mockProvisioner.ts)
 *   LocalProvisioner           local wrangler D1 + file edits; scripts/add-store.mjs (no login, no network)
 *   RealCloudflareProvisioner  Cloudflare REST API (cloudflareProvisioner.ts). Written from memory of the API reference,
 *                              NEVER constructed in M1: its constructor throws.
 * The flow itself lives in provision.ts and only talks to this interface.
 */
export interface D1Info {
  /** Database name, tulid-<slug>. */
  name: string;
  /** Cloudflare database id (a placeholder uuid locally). */
  id: string;
}

export interface MigrationFile {
  /** e.g. 0040_admin_users_audit.sql: the same names wrangler records in d1_migrations. */
  name: string;
  sql: string;
}

export interface StoreRegistration {
  slug: string;
  hostnames: string[];
  dbBinding: string;
  canonicalOrigin: string;
  currency: string;
  themeId: string;
  status: 'provisioning' | 'active';
  createdAt: string;
}

export interface InviteRow {
  nonce: string;
  email: string;
  role: 'owner' | 'staff';
  issuedBy: string;
  expiresAt: string;
}

export interface Provisioner {
  readonly kind: 'mock' | 'local' | 'cloudflare';
  /** Every D1 database on the account (the free-plan cap counts all of them). */
  listD1(): Promise<D1Info[]>;
  /** Create tulid-<slug>. `locationHint` is "apac" for these stores. */
  createD1(name: string, locationHint: 'apac' | 'wnam' | 'enam' | 'weur' | 'eeur' | 'oc'): Promise<D1Info>;
  /** Apply every migration not yet recorded in the database's d1_migrations table. Idempotent. */
  runMigrations(db: D1Info, migrations: MigrationFile[]): Promise<{ applied: string[]; skipped: string[] }>;
  /** Record the store in the platform registry (status 'provisioning'). Idempotent per slug. */
  registerStore(entry: StoreRegistration): Promise<void>;
  /**
   * Redeploy the Worker with `db` added as binding `binding`, and the full registry as the TENANTS_JSON text binding.
   * Sets the registry entry to 'active' when the deploy succeeds. Never deletes anything.
   */
  redeploy(opts: { binding: string; db: D1Info; slug: string }): Promise<{ versionId: string }>;
  /** Insert the first owner's invitation row into the new database (the running Worker has no binding for it yet). */
  insertInvite(db: D1Info, row: InviteRow): Promise<void>;
}
