import type { D1Info, InviteRow, MigrationFile, Provisioner, StoreRegistration } from './provisioner.ts';

/**
 * Cloudflare REST API provisioner. WRITTEN, NEVER ENABLED IN M1.
 *
 *   - The constructor throws, so no code path can build one by accident, and nothing in the repo constructs it.
 *     Turning it on is a deliberate edit of this file plus a reviewed token, after the shapes below are checked.
 *   - Endpoint shapes are written from memory of the Cloudflare API reference. The Cloudflare docs could not be
 *     reached while writing M1, so EVERY entry in ENDPOINTS is marked verified: false. M1-RESULTS.md repeats the table.
 *     Check each against https://developers.cloudflare.com/api/ before the first real call.
 *   - The API token never lives in code or in D1. It would be a Worker secret (`wrangler secret put CLOUDFLARE_API_TOKEN`)
 *     read from `env` when the dashboard runs, or a GitHub Actions secret if provisioning moved to CI. A token that
 *     can edit Workers scripts and D1 is account-wide power: see the risks in M1-RESULTS.md.
 *   - Like every Provisioner it has no delete method.
 */
export interface EndpointShape {
  /** What the step calls. */
  use: string;
  method: 'GET' | 'POST' | 'PATCH' | 'PUT';
  path: string;
  body: string;
  /** VERIFIED-in-docs means someone compared this line with the published API reference. Nobody has yet. */
  verified: false;
  note?: string;
}

export const ENDPOINTS: Record<string, EndpointShape> = {
  listD1: {
    use: 'count every D1 database (cap check) and find an existing tulid-<slug>',
    method: 'GET',
    path: '/accounts/{account_id}/d1/database?per_page=100',
    body: '(none)',
    verified: false,
    note: 'Response result[] items carry uuid and name. Paged: follow result_info if there are more than 100.',
  },
  createD1: {
    use: 'create tulid-<slug>',
    method: 'POST',
    path: '/accounts/{account_id}/d1/database',
    body: '{ "name": "tulid-<slug>", "primary_location_hint": "apac" }',
    verified: false,
    note: 'Location hint values (apac, wnam, enam, weur, eeur, oc) are assumed from the D1 docs.',
  },
  runMigrations: {
    use: 'apply SQL to the new database and record it in d1_migrations',
    method: 'POST',
    path: '/accounts/{account_id}/d1/database/{database_id}/query',
    body: '{ "sql": "<one migration file>", "params": [] }',
    verified: false,
    note: 'Assumes a multi-statement sql string is accepted. If not, split on statements or use /raw. The d1_migrations bookkeeping table is created and filled by us, in the same format wrangler uses (id, name, applied_at).',
  },
  getScriptSettings: {
    use: 'read the Worker\'s current bindings before changing them (the PATCH below replaces the list)',
    method: 'GET',
    path: '/accounts/{account_id}/workers/scripts/{script_name}/settings',
    body: '(none)',
    verified: false,
  },
  patchScriptSettings: {
    use: 'redeploy: add the new D1 binding and set the TENANTS_JSON text binding in one call',
    method: 'PATCH',
    path: '/accounts/{account_id}/workers/scripts/{script_name}/settings',
    body: 'multipart/form-data, field "settings" = { "bindings": [ ...existing, {"type":"d1","name":"DB_<SLUG>","id":"<uuid>"}, {"type":"plain_text","name":"TENANTS_JSON","text":"<registry>"} ] }',
    verified: false,
    note: 'Assumes the call creates a new version and deploys it, and that the bindings array replaces the old one. Also unverified: the 5 KB limit per plain-text binding that bounds TENANTS_JSON.',
  },
};

export interface CloudflareProvisionerOptions {
  accountId: string;
  scriptName: string;
  /** From a Worker secret. Never from code or D1. */
  apiToken: string;
  fetch?: typeof fetch;
  /** Current registry as JSON, merged with the new store, sent as the TENANTS_JSON binding. */
  registryJson: (add: StoreRegistration) => string;
}

const API = 'https://api.cloudflare.com/client/v4';

export class RealCloudflareProvisioner implements Provisioner {
  readonly kind = 'cloudflare' as const;
  // Never assigned in M1: the constructor always throws. The methods below are written for the day it does not.
  private readonly opts!: CloudflareProvisionerOptions;
  private pending: StoreRegistration | undefined;

  constructor(_opts: CloudflareProvisionerOptions) {
    throw new Error(
      'RealCloudflareProvisioner is disabled in M1: its endpoint shapes are unverified and no Cloudflare call may be made. ' +
        'See src/features/platform/cloudflareProvisioner.ts and M1-RESULTS.md.',
    );
  }

  private async call<T>(method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}): Promise<T> {
    const f = this.opts.fetch ?? fetch;
    const res = await f(`${API}${path}`, {
      method,
      body,
      headers: { authorization: `Bearer ${this.opts.apiToken}`, ...headers },
    });
    const json = (await res.json().catch(() => null)) as { success?: boolean; result?: T; errors?: Array<{ message?: string }> } | null;
    if (!res.ok || !json?.success) {
      throw new Error(`Cloudflare API ${method} ${path} failed: ${res.status} ${json?.errors?.map((e) => e.message).join('; ') ?? ''}`);
    }
    return json.result as T;
  }

  private account(path: string): string {
    return `/accounts/${this.opts.accountId}${path}`;
  }

  async listD1(): Promise<D1Info[]> {
    const rows = await this.call<Array<{ uuid: string; name: string }>>('GET', this.account('/d1/database?per_page=100'));
    return rows.map((r) => ({ id: r.uuid, name: r.name }));
  }

  async createD1(name: string, locationHint: string): Promise<D1Info> {
    const r = await this.call<{ uuid: string; name: string }>(
      'POST',
      this.account('/d1/database'),
      JSON.stringify({ name, primary_location_hint: locationHint }),
      { 'content-type': 'application/json' },
    );
    return { id: r.uuid, name: r.name };
  }

  async runMigrations(db: D1Info, migrations: MigrationFile[]): Promise<{ applied: string[]; skipped: string[] }> {
    const query = (sql: string) =>
      this.call<Array<{ results?: Array<Record<string, unknown>> }>>(
        'POST',
        this.account(`/d1/database/${db.id}/query`),
        JSON.stringify({ sql, params: [] }),
        { 'content-type': 'application/json' },
      );
    await query('CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)');
    const rows = await query('SELECT name FROM d1_migrations');
    const done = new Set((rows[0]?.results ?? []).map((r) => String(r.name)));
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const m of migrations) {
      if (done.has(m.name)) {
        skipped.push(m.name);
        continue;
      }
      // The file's statements and its bookkeeping row go in one request; the file name is a repo constant, not user input.
      await query(`${m.sql}\n;INSERT INTO d1_migrations (name) VALUES ('${m.name.replace(/'/g, "''")}');`);
      applied.push(m.name);
    }
    return { applied, skipped };
  }

  async registerStore(entry: StoreRegistration): Promise<void> {
    // The registry document is part of the Worker's bindings (TENANTS_JSON), written by redeploy() together with the
    // D1 binding so the two can never disagree. Registering only remembers the entry for that call.
    this.pending = entry;
  }

  async redeploy(opts: { binding: string; db: D1Info; slug: string }): Promise<{ versionId: string }> {
    if (!this.pending || this.pending.slug !== opts.slug) throw new Error('registerStore() must run before redeploy()');
    const path = this.account(`/workers/scripts/${this.opts.scriptName}/settings`);
    const current = await this.call<{ bindings?: Array<Record<string, unknown>> }>('GET', path);
    const keep = (current.bindings ?? []).filter((b) => b.name !== opts.binding && b.name !== 'TENANTS_JSON');
    const bindings = [
      ...keep,
      { type: 'd1', name: opts.binding, id: opts.db.id },
      { type: 'plain_text', name: 'TENANTS_JSON', text: this.opts.registryJson({ ...this.pending, status: 'active' }) },
    ];
    const form = new FormData();
    form.set('settings', JSON.stringify({ bindings }));
    const r = await this.call<{ id?: string }>('PATCH', path, form);
    return { versionId: r.id ?? 'unknown' };
  }

  async insertInvite(db: D1Info, row: InviteRow): Promise<void> {
    await this.call(
      'POST',
      this.account(`/d1/database/${db.id}/query`),
      JSON.stringify({
        sql: "INSERT INTO auth_tokens (nonce, kind, email, role, issued_by, expires_at) VALUES (?1, 'invite', ?2, ?3, ?4, ?5)",
        params: [row.nonce, row.email, row.role, row.issuedBy, row.expiresAt],
      }),
      { 'content-type': 'application/json' },
    );
    await this.call(
      'POST',
      this.account(`/d1/database/${db.id}/query`),
      JSON.stringify({
        sql: 'INSERT INTO store_owner (email) VALUES (?1) ON CONFLICT(email) DO NOTHING',
        params: [row.email],
      }),
      { 'content-type': 'application/json' },
    );
  }
}
