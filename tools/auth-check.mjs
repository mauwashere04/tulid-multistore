// Sign-in, invite, reset, logout and role checks for the admin scheme, against a running `wrangler dev` of this
// build with BENCH_ENABLED=1 in dist/server/.dev.vars (links are captured instead of emailed) and seeded stores
// (node tools/seed-tenants.mjs). The admin lives at /app (its API at /app/api); the retired /admin paths are checked
// only as redirects. Store rows are read from the one pooled database (DB_POOL), scoped by tenant_id.
//
//   node tools/auth-check.mjs [--base http://127.0.0.1:8787]
//
// It resets the auth rows of the alpha and beta stores first (users, links, audit; local files only), so it can be re-run. Exit code 0 only if every check passes. Results: .spike/auth-check.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORM_HEADERS, form, noKeepAlive, req, waitForServer } from './lib/req.mjs';
import { d1Row, root } from './lib/links.mjs';

noKeepAlive();

const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:8787';
const HOST = { alpha: 'alpha.localhost:8787', beta: 'beta.localhost:8787' };

const checks = [];
const quiet = args.includes('--quiet'); // print failures and the summary only
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  if (!ok || !quiet) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

const origin = (slug) => `http://${HOST[slug]}`;
const get = (slug, path, cookie) => req(base, path, { host: HOST[slug], headers: cookie ? { cookie } : {} });
const post = (slug, path, fields, cookie) =>
  req(base, path, {
    method: 'POST',
    host: HOST[slug],
    headers: { ...FORM_HEADERS(origin(slug)), ...(cookie ? { cookie } : {}) },
    body: form(fields),
  });
const sessionCookie = (res) => {
  const c = res.setCookie.find((x) => x.startsWith('admin_session=') && !/^admin_session=;/.test(x) && !/max-age=0/i.test(x));
  return c ? c.split(';')[0] : null;
};
const cleared = (res) => res.setCookie.some((x) => x.startsWith('admin_session=') && (/^admin_session=;/.test(x) || /max-age=0/i.test(x) || /expires=Thu, 01 Jan 1970/i.test(x)));
const links = async (slug, email, kind) => JSON.parse((await get(slug, `/api/dev-links?email=${encodeURIComponent(email)}&kind=${kind}`)).body).links;

await waitForServer(base);

// ── fixture reset (through the Worker's dev-only route, so wrangler dev does not reload) ────────────────────────
const dev = (slug, fields) => post(slug, '/api/dev-auth', fields);
for (const slug of ['alpha', 'beta']) {
  const r = await dev(slug, { action: 'reset' });
  if (r.status !== 200) {
    console.error(`/api/dev-auth answered ${r.status} for ${slug}. Is BENCH_ENABLED=1 in dist/server/.dev.vars and are the tenants migrated (node tools/seed-tenants.mjs --migrate-only)?`);
    process.exit(1);
  }
}
// A store that still holds the retired password hash (beta): flagged for reset, never read.
await dev('beta', { action: 'legacy' });

async function acceptInvite(slug, email, role) {
  const url = JSON.parse((await dev(slug, { action: 'invite', email, role })).body).url;
  const token = new URL(url).searchParams.get('token');
  const preview = await get(slug, `/app/verify?token=${encodeURIComponent(token)}`);
  const res = await post(slug, '/app/verify', { token });
  return { token, preview, res, cookie: sessionCookie(res) };
}

// ── anonymous visitors and the closed wizard ───────────────────────────────────────────────────────────────────
for (const slug of ['alpha', 'beta']) {
  const a = await get(slug, '/app');
  check(`${slug}: /app without a session redirects to sign-in`, a.status === 303 && a.headers.location === '/app/login', `${a.status} ${a.headers.location}`);
  const s = await get(slug, '/app/setup');
  check(`${slug}: /app/setup without an invitation is refused (sign-in)`, s.status === 303 && s.headers.location === '/app/login', `${s.status}`);
  const sp = await post(slug, '/app/setup', { store_name: 'x', time_zone: 'UTC' });
  check(`${slug}: POST /app/setup without a session is refused`, sp.status === 303 && sp.headers.location === '/app/login', `${sp.status}`);
  const api = await get(slug, '/app/api/users');
  check(`${slug}: admin API without a session is 401`, api.status === 401, `${api.status}`);
}

// ── the retired /admin prefix is a permanent redirect to /app, keeping subpath and query; a POST is replayed (308) ────
for (const slug of ['alpha', 'beta']) {
  for (const [from, to] of [['/admin', '/app'], ['/admin/orders/5?tab=items', '/app/orders/5?tab=items'], ['/admin/login', '/app/login'], ['/api/admin/users', '/app/api/users']]) {
    const r = await get(slug, from);
    check(`${slug}: ${from} redirects to ${to}`, r.status === 301 && r.headers.location === to, `${r.status} ${r.headers.location}`);
  }
  const rp = await post(slug, '/admin/login', { email: 'x@y.test' });
  check(`${slug}: POST /admin/login is replayed at /app/login (308)`, rp.status === 308 && rp.headers.location === '/app/login', `${rp.status} ${rp.headers.location}`);
}

// ── legacy password hash: flagged, never accepted ──────────────────────────────────────────────────────────────
const legacyPage = await get('beta', '/app/login');
// Sign-in says nothing about the store's history: the old "retired password" notice is gone, so a store that still
// holds a hash looks exactly like one that never did.
check('beta: a retired password hash shows no notice on the sign-in page', !/retired/i.test(legacyPage.body), legacyPage.status);
const legacyTry = await post('beta', '/app/login', { password: 'anything-at-all' });
check('beta: a password POST signs nobody in (no session cookie)', !sessionCookie(legacyTry) && legacyTry.status !== 303, `${legacyTry.status}`);

// ── invite -> session (alpha and beta) ─────────────────────────────────────────────────────────────────────────
const owner = {};
for (const slug of ['alpha', 'beta']) {
  const email = `owner-${slug}@${slug}.test`;
  const r = await acceptInvite(slug, email, 'owner');
  owner[slug] = { email, ...r };
  check(`${slug}: invite link opens a confirm page and GET does not spend it`, r.preview.status === 200 && r.preview.body.includes('Accept invitation'));
  check(`${slug}: accepting the invite signs the owner in (303 to /app)`, r.res.status === 303 && !!r.cookie, `${r.res.status} ${r.res.headers.location}`);
  const raw = r.res.setCookie.find((c) => c.startsWith('admin_session=')) ?? '';
  check(`${slug}: session cookie is host-only, HttpOnly, SameSite=Lax, and scoped to Path=/app`, raw && !/domain=/i.test(raw) && /httponly/i.test(raw) && /samesite=lax/i.test(raw) && /path=\/app(;|$)/i.test(raw), raw.replace(/=[^;]+/, '=…').slice(0, 110));
  const replay = await post(slug, '/app/verify', { token: r.token });
  check(`${slug}: the same invite link cannot be used twice`, !sessionCookie(replay) && replay.body.includes('already used'), `${replay.status}`);
  const home = await get(slug, '/app', r.cookie);
  check(`${slug}: owner reaches /app`, home.status === 200, `${home.status}`);
}
const legacyLeft = d1Row('beta', "SELECT COUNT(*) AS n FROM settings WHERE tenant_id = :tenant AND key IN ('admin_password_hash', 'admin_legacy_reset')");
check('beta: the first owner removes the retired password hash and the reset flag', legacyLeft?.n === 0, `rows left ${legacyLeft?.n}`);

// ── a session from one host is rejected on the other ───────────────────────────────────────────────────────────
for (const [from, to] of [['alpha', 'beta'], ['beta', 'alpha']]) {
  const page = await get(to, '/app', owner[from].cookie);
  check(`${from} session sent to ${to}: page redirects to sign-in`, page.status === 303 && page.headers.location === '/app/login', `${page.status}`);
  const api = await get(to, '/app/api/users', owner[from].cookie);
  check(`${from} session sent to ${to}: admin API is 401`, api.status === 401, `${api.status}`);
}

// ── owner pages ────────────────────────────────────────────────────────────────────────────────────────────────
for (const path of ['/app/users', '/app/products', '/app/stock', '/app/orders', '/app/settings']) {
  const r = await get('alpha', path, owner.alpha.cookie);
  check(`alpha owner: ${path} is 200`, r.status === 200, `${r.status}`);
}

// ── sign in again by emailed link (the reset path) ─────────────────────────────────────────────────────────────
const unknown = await post('alpha', '/app/login', { email: 'nobody@alpha.test' });
const SENT = 'If that account exists, we sent a link.'; // SIGNIN_COPY.sent in src/features/auth/signinPages.ts
check('alpha: sign-in form answers the same for an unknown address', unknown.status === 200 && unknown.body.includes(SENT));
check('alpha: ... and no link exists for it', (await links('alpha', 'nobody@alpha.test', 'login')).length === 0);
const ask = await post('alpha', '/app/login', { email: owner.alpha.email.toUpperCase() });
check('alpha: sign-in form accepts the owner address (any case)', ask.status === 200 && ask.body.includes(SENT));
check('alpha: a known and an unknown address get the same status and the same sentence', ask.status === unknown.status && ask.body.includes(SENT) && unknown.body.includes(SENT));
const login = await links('alpha', owner.alpha.email, 'login');
check('alpha: exactly one sign-in link was issued (captured, no email provider called)', login.length === 1, `${login.length}`);
await post('alpha', '/app/login', { email: owner.alpha.email });
check('alpha: a second request within a minute issues no second link', (await links('alpha', owner.alpha.email, 'login')).length === 1);
const loginToken = new URL(login[0].url).searchParams.get('token');
check('alpha: the sign-in link points at the store\'s own origin', login[0].url.startsWith('http://alpha.localhost:8787/app/verify'));
const wrongStore = await get('beta', `/app/verify?token=${encodeURIComponent(loginToken)}`);
check('beta: alpha\'s sign-in link is rejected', wrongStore.body.includes('invalid, expired'));
const wrongStorePost = await post('beta', '/app/verify', { token: loginToken });
check('beta: alpha\'s sign-in link cannot be spent', !sessionCookie(wrongStorePost));
const spent = await post('alpha', '/app/verify', { token: loginToken });
const cookie2 = sessionCookie(spent);
check('alpha: the emailed link signs the owner in', spent.status === 303 && !!cookie2, `${spent.status}`);
check('alpha: the sign-in link is single use', !sessionCookie(await post('alpha', '/app/verify', { token: loginToken })));

// ── logout ─────────────────────────────────────────────────────────────────────────────────────────────────────
const out = await get('alpha', '/app/logout', cookie2);
check('alpha: logout clears the cookie and returns to sign-in', out.status === 303 && out.headers.location === '/app/login' && cleared(out), `${out.status}`);
check('alpha: without the cookie /app is closed again', (await get('alpha', '/app')).status === 303);

// ── staff: invited by the owner, limited by role ───────────────────────────────────────────────────────────────
const staffEmail = 'staff@alpha.test';
const inv = await post('alpha', '/app/api/users', { _action: 'invite', email: staffEmail, role: 'staff' }, owner.alpha.cookie);
check('alpha owner: can invite a staff member', inv.status === 303 && /notice=/.test(inv.headers.location ?? ''), `${inv.headers.location}`);
const ownerInv = await post('alpha', '/app/api/users', { _action: 'invite', email: 'x@alpha.test', role: 'owner' }, owner.alpha.cookie);
check('alpha owner: cannot invite another owner (platform only)', /error=/.test(ownerInv.headers.location ?? ''), `${ownerInv.headers.location}`);
const staffLink = (await links('alpha', staffEmail, 'invite'))[0];
check('alpha: the staff invitation was captured', !!staffLink);
const staffToken = new URL(staffLink.url).searchParams.get('token');
const staffRes = await post('alpha', '/app/verify', { token: staffToken });
const staff = sessionCookie(staffRes);
check('alpha: staff accepts the invitation', staffRes.status === 303 && !!staff, `${staffRes.status}`);

for (const path of ['/app', '/app/orders', '/app/stock']) {
  const r = await get('alpha', path, staff);
  check(`alpha staff: ${path} is allowed`, r.status === 200, `${r.status}`);
}
for (const path of ['/app/products', '/app/products/new', '/app/settings', '/app/shipping', '/app/users', '/app/setup', '/app/categories', '/app/media', '/app/pages', '/app/navigation']) {
  const r = await get('alpha', path, staff);
  check(`alpha staff: ${path} is forbidden (403)`, r.status === 403, `${r.status}`);
}
const productId = d1Row('alpha', "SELECT public_id FROM products WHERE tenant_id = :tenant AND slug = 'alpha-anvil'")?.public_id;
const stockSet = await post('alpha', '/app/api/stock', { product_id: productId, stock: '33' }, staff);
check('alpha staff: can set stock', stockSet.status === 303 && /saved=1/.test(stockSet.headers.location ?? ''), `${stockSet.headers.location}`);
check('alpha staff: the stock change landed', d1Row('alpha', "SELECT stock FROM products WHERE tenant_id = :tenant AND slug = 'alpha-anvil'")?.stock === 33);
for (const [label, path, fields] of [
  ['create a product', '/app/api/products', { name: 'x', price: '1', stock: '1' }],
  ['issue a refund', '/app/api/orders/ord_aaaaaaaaaaaaaaaaaaaa', { _action: 'refund' }],
  ['open the refund queue', '/app/api/refunds', { _action: 'dismiss_refund_event', event_id: 'x' }],
  ['manage users', '/app/api/users', { _action: 'invite', email: 'y@alpha.test', role: 'staff' }],
  ['edit settings via the email API', '/app/api/email/test', {}],
]) {
  const r = await post('alpha', path, fields, staff);
  check(`alpha staff: cannot ${label} (403)`, r.status === 403, `${r.status}`);
}

// ── sign out everywhere, and re-invite, end old sessions ───────────────────────────────────────────────────────
const staffId = d1Row('alpha', `SELECT id FROM admin_users WHERE tenant_id = :tenant AND email = '${staffEmail}'`)?.id;
const revoke = await post('alpha', '/app/api/users', { _action: 'revoke_sessions', user_id: String(staffId) }, owner.alpha.cookie);
check('alpha owner: can sign a staff member out everywhere', revoke.status === 303 && /notice=/.test(revoke.headers.location ?? ''));
check('alpha: the staff cookie stops working immediately', (await get('alpha', '/app/orders', staff)).status === 303);
const reinvite = await acceptInvite('alpha', owner.alpha.email, 'owner');
check('alpha: re-inviting the owner works', !!reinvite.cookie);
check('alpha: ... and the owner\'s earlier session is dead', (await get('alpha', '/app', owner.alpha.cookie)).status === 303);
const disable = await post('alpha', '/app/api/users', { _action: 'disable', user_id: String(staffId) }, reinvite.cookie);
check('alpha owner: can disable staff', disable.status === 303);
const ownerId = d1Row('alpha', `SELECT id FROM admin_users WHERE tenant_id = :tenant AND email = '${owner.alpha.email}'`)?.id;
const self = await post('alpha', '/app/api/users', { _action: 'disable', user_id: String(ownerId) }, reinvite.cookie);
check('alpha owner: cannot disable themself', /error=/.test(self.headers.location ?? ''));

// ── audit trail ────────────────────────────────────────────────────────────────────────────────────────────────
const actions = d1Row(
  'alpha',
  "SELECT group_concat(DISTINCT action) AS a FROM admin_audit WHERE tenant_id = :tenant",
)?.a ?? '';
for (const a of ['invite_accepted', 'login', 'logout', 'invite_issued', 'stock_changed', 'sessions_revoked', 'user_disabled']) {
  check(`alpha audit trail has "${a}"`, actions.split(',').includes(a), actions);
}

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'auth-check.json'), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(failed.length === 0 ? `\nAUTH CHECK: PASS (${checks.length} checks)` : `\nAUTH CHECK: FAIL (${failed.length} of ${checks.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);
