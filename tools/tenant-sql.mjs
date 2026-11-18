// Run SQL for ONE store against the pooled database (DB_POOL), locally. The SQL names its store with the same `:tenant`
// token the Worker's tenantDb() uses; this tool replaces it with the validated, quoted store id and runs the result with
// wrangler (through tools/wr.mjs, non-interactive). It is the one way the shell scripts and fixtures write store rows.
//
//   node tools/tenant-sql.mjs <store> --file seed.sql                       [--persist-to <dir>] [--json]
//   node tools/tenant-sql.mjs <store> --command "UPDATE products SET stock = 1 WHERE tenant_id = :tenant AND slug = 'x'" [--persist-to <dir>] [--json]
//
// A statement string is always written to a temp file and run with `d1 execute --file`: `--command` runs only the FIRST
// statement of a multi-statement string, silently dropping the rest. `--json` prints wrangler's JSON result (for scripts
// that read a value back). Local only: there is deliberately no --remote here. TENANT_SQL_TIMEOUT_MS overrides the 5-minute limit.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const store = argv[0];
const opt = (name) => (argv.includes(`--${name}`) ? argv[argv.indexOf(`--${name}`) + 1] : undefined);
const fail = (message) => {
  console.error(message);
  process.exit(2);
};

if (!store || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(store)) fail('usage: node tools/tenant-sql.mjs <store> (--file <path> | --command "<sql>") [--persist-to <dir>] [--json]');
const file = opt('file');
const command = opt('command');
if (!file === !command) fail('Give exactly one of --file or --command.');

const sql = (file ? readFileSync(resolve(file), 'utf8') : command).replaceAll(':tenant', `'${store}'`);
const dir = mkdtempSync(join(tmpdir(), 'tenant-sql-'));
const tmp = join(dir, 'run.sql');
writeFileSync(tmp, sql);
try {
  const args = ['d1', 'execute', 'DB_POOL', '--local', ...(opt('persist-to') ? ['--persist-to', opt('persist-to')] : []), ...(argv.includes('--json') ? ['--json'] : []), `--file=${tmp}`];
  const res = spawnSync(process.execPath, [join(root, 'tools', 'wr.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: Number(process.env.TENANT_SQL_TIMEOUT_MS) || 300_000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (res.status !== 0) {
    console.error(`wrangler d1 execute failed (exit ${res.status}):\n${(res.stdout ?? '').slice(-1500)}\n${(res.stderr ?? '').slice(-1500)}`);
    process.exit(1);
  }
  if (argv.includes('--json')) process.stdout.write(res.stdout ?? '');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
