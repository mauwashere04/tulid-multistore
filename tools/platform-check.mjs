// Operator console checks, against a running DEV server of this build (`npm run dev -- --port 8787`: the dev-only routes
// /api/dev-links and /api/dev-platform exist only under `astro dev`) with these in .dev.vars:
//   BENCH_ENABLED=1                 links are captured instead of emailed
//   PLATFORM_ADMINS=operator@tulid.test
//   STOREPIER_BASE_ORIGIN=http://platform.localhost:8787     only that host (and the bundled platform host) is the
//                                   platform host, so lookalike hosts are 404 (without it ANY unknown host is the platform host)
// and the stores alpha, beta and gamma migrated and seeded (node tools/seed-tenants.mjs).
//
//   node tools/platform-check.mjs [--base http://127.0.0.1:8787] [--quiet]
//
// The console is at /op on the platform host; a store's admin is at /app. The retired /platform and /admin prefixes are
// checked only as redirects. Stores are rows in ONE pooled database, so creating a store adds no database and no binding.
//
// What it proves, in order:
//   A  access: the platform host needs an operator session; store hosts never serve /op; lookalike hosts 404; retired paths redirect
//   B  operator sign-in by single-use emailed link (captured), host-only cookie scoped to /op, cooldown, tampered / foreign links
//   C  the dashboard lists alpha, beta and gamma with slug, hostnames, status, currency, theme, shard, created date
//   D  a store created through the dashboard: three steps recorded (validate, register, invite), served at once, owner invite stored
//   E  creating stores adds no database (one pooled DB whatever the number of stores)
//   F  owner invites: send, accept, resend (replaces the old one), revoke; an invite made by the Node signer is accepted by the Worker
//   G  jump into a store's admin: host-only cookie with role platform, single use, slug bound, 60 s expiry, audited
//   H  owner / staff / forged / expired / revoked sessions never see the dashboard (403 or sign-in redirect)
// Re-runnable: it resets the platform KV state first (dev route). Run it BEFORE tools/isolation-check.mjs on a fresh setup.
// Exit code 0 only if every check passes. Results: .spike/platform-check.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORM_HEADERS, form, noKeepAlive, req, waitForServer } from './lib/req.mjs';
import { d1, d1Row, issueInvite, root, signJumpToken, signPlatformCookie } from './lib/links.mjs';

noKeepAlive();

const args = process.argv.slice(2);
const base = args.includes('--base') ? args[args.indexOf('--base') + 1] : 'http://127.0.0.1:8787';
const OPERATOR = 'operator@tulid.test';
const PH = 'platform.localhost:8787';
const HOST = (slug) => `${slug}.localhost:8787`;
const ORIGIN = (host) => `http://${host}`;

const checks = [];
const quiet = args.includes('--quiet');
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail });
  const label = name.startsWith('SKIP') ? 'SKIP' : ok ? 'PASS' : 'FAIL';
  if (!ok || !quiet || label === 'SKIP') console.log(`${label}  ${name}${detail ? `  (${detail})` : ''}`);
}

// ── tiny clients ───────────────────────────────────────────────────────────────────────────────────────────────
const pget = (path, cookie, extra = {}) => req(base, path, { host: PH, headers: { ...(cookie ? { cookie } : {}), ...extra } });
const ppost = (path, fields, cookie, extra = {}) =>
  req(base, path, { method: 'POST', host: PH, headers: { ...FORM_HEADERS(ORIGIN(PH)), ...(cookie ? { cookie } : {}), ...extra }, body: form(fields) });
const JSON_ACCEPT = { accept: 'application/json' };
const dash = async (cookie) => JSON.parse((await pget('/op', cookie, JSON_ACCEPT)).body);
const act = async (fields, cookie) => {
  const r = await ppost('/op', fields, cookie, JSON_ACCEPT);
  let body = null;
  try {
    body = JSON.parse(r.body);
  } catch {
    /* not JSON: a redirect or an error page */
  }
  return { r, body };
};
const sget = (slug, path, cookie) => req(base, path, { host: HOST(slug), headers: cookie ? { cookie } : {} });
const spost = (slug, path, fields, cookie) =>
  req(base, path, { method: 'POST', host: HOST(slug), headers: { ...FORM_HEADERS(ORIGIN(HOST(slug))), ...(cookie ? { cookie } : {}) }, body: form(fields) });
const cookieOf = (res, name) => {
  const c = res.setCookie.find((x) => x.startsWith(`${name}=`) && !/^[^=]+=;/.test(x) && !/max-age=0/i.test(x));
  return c ? c.split(';')[0] : null;
};
const rawCookie = (res, name) => res.setCookie.find((x) => x.startsWith(`${name}=`)) ?? '';
const devLinks = async (query) => JSON.parse((await pget(`/api/dev-links?${query}`)).body).links;
const tokenOf = (url) => new URL(url).searchParams.get('token');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await waitForServer(base);
const suffix = Date.now().toString(36).slice(-5);
const INVALID = /invalid, expired, or already used/;

// ── A. access control ───────────────────────────────────────────────────────────────────────────────────────────
{
  const r = await pget('/op');
  check('A1 platform host, no session: /op redirects to /op/login', r.status === 303 && r.headers.location === '/op/login', `${r.status} ${r.headers.location}`);
  const root1 = await pget('/');
  check('A2 platform host: / goes to the operator console (/op)', root1.status === 302 && root1.headers.location === '/op', `${root1.status} ${root1.headers.location}`);
  const api = await ppost('/op', { action: 'create', slug: 'sneaky', store_name: 'x', owner_email: 'a@b.co', currency: 'usd', hostname: 'sneaky.localhost' });
  check('A3 platform host, no session: POST /op does nothing (redirect to sign-in)', api.status === 303 && api.headers.location === '/op/login', `${api.status}`);
  const login = await pget('/op/login');
  check('A4 sign-in page is public and 200', login.status === 200 && /Platform sign in/.test(login.body), `${login.status}`);
  check('A5 platform responses are never cached (cache-control: no-store)', /no-store/.test(r.headers['cache-control'] ?? '') && /no-store/.test(login.headers['cache-control'] ?? ''), `${r.headers['cache-control']} / ${login.headers['cache-control']}`);
  for (const slug of ['alpha', 'beta', 'gamma']) {
    for (const path of ['/op', '/op/login', '/op/verify', '/op/logout', '/api/platform/stores']) {
      const x = await sget(slug, path);
      check(`A6 store host ${slug}: ${path} is 404`, x.status === 404, `${x.status}`);
    }
  }
  // The retired prefix is a redirect on every host, so old bookmarks and emailed links keep working.
  for (const [who, get] of [['platform host', pget], ['store host alpha', (p) => sget('alpha', p)]]) {
    const a = await get('/platform');
    const b = await get('/platform/login?next=1');
    check(`A6b ${who}: /platform redirects to /op, /platform/login?next=1 to /op/login?next=1`, a.status === 301 && a.headers.location === '/op' && b.status === 301 && b.headers.location === '/op/login?next=1', `${a.status} ${a.headers.location} / ${b.status} ${b.headers.location}`);
  }
  // Under `astro dev`, Vite's own host filter answers 403 for names outside *.localhost (and for an upper-case ".LOCALHOST" or a
  // trailing dot) before the Worker runs; the Worker answers 404 for the rest. Case and trailing-dot normalisation are
  // unit-tested in src/features/tenant/addressing.test.ts.
  for (const [h, expected] of [['platform.localhost.evil.com', [404, 403]], ['xplatform.localhost', [404]], ['Platform.localhost', [303]]]) {
    const x = await req(base, '/op', { host: h });
    // 'Platform.localhost' is the same host once case is normalised; the others are not.
    check(`A7 host "${h}": /op is ${expected.join(' or ')}`, expected.includes(x.status), `${x.status}`);
  }
  for (const path of ['/products', '/cart', '/api/products', '/api/dev-bench', '/api/dev-tenants', '/api/dev-auth', '/s/nosuchstore/', '/hooks/stripe']) {
    const x = await pget(path);
    check(`A8 platform host serves no storefront or store API: ${path} is 404`, x.status === 404, `${x.status}`);
  }
  const noStore = await pget('/app/login');
  check('A8b /app/login on the platform host (no session) is the generic email-only sign-in: no store field, no data, no cookie', noStore.status === 200 && /name="email"/.test(noStore.body) && !/name="store"|Store address|Sign in to your store/.test(noStore.body) && noStore.setCookie.length === 0, `${noStore.status}`);
  const noStoreA = await pget('/app/login?store=nosuchstore');
  check('A8c /app/login ignores ?store=: a made-up store gets the same page', noStoreA.status === noStore.status && noStoreA.body === noStore.body, `${noStoreA.status}`);
  const pbogus = await pget('/app/verify?token=bogus');
  const sbogus = await sget('alpha', '/app/verify?token=bogus');
  check('A8d /app/verify with a token that names no store is the neutral invalid-link page (same status as a store host, no store name)', pbogus.status === 200 && sbogus.status === 200 && INVALID.test(pbogus.body) && INVALID.test(sbogus.body) && !/alpha|beta|gamma/i.test(pbogus.body), `${pbogus.status} / ${sbogus.status}`);
  const probots = await pget('/robots.txt');
  check('A8e the platform robots.txt names no store, hostname or sitemap, and keeps crawlers out of /app and /op', probots.status === 200 && !/alpha|beta|gamma|localhost|sitemap/i.test(probots.body) && /Disallow: \/app\//.test(probots.body) && /Disallow: \/op\//.test(probots.body), `${probots.status}`);
  const arobots = await sget('alpha', '/robots.txt');
  check('A8f a store on its own hostname lists only its own sitemap in its robots.txt', arobots.status === 200 && /^Sitemap: https?:\/\/alpha\.[^\s]*\/sitemap\.xml$/m.test(arobots.body) && !/beta|gamma/i.test(arobots.body) && (arobots.body.match(/^Sitemap:/gm) ?? []).length === 1, `${arobots.status}`);
  const cross = await req(base, '/op/login', { method: 'POST', host: PH, headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' }, body: form({ email: OPERATOR }) });
  check('A9 cross-site POST to the platform host is 403', cross.status === 403, `${cross.status}`);
}

// ── reset, then B. operator sign-in ─────────────────────────────────────────────────────────────────────────────
// (the reset route is only reachable with a Host of the platform entry and BENCH_ENABLED=1)
{
  const r = await ppost('/api/dev-platform', { action: 'reset' });
  if (r.status !== 200) {
    console.error(`/api/dev-platform answered ${r.status}. Is BENCH_ENABLED=1 in .dev.vars, and is this \`astro dev\` (the dev-only routes are not in a built Worker)?`);
    process.exit(1);
  }
}
let cookie = null;
{
  const stranger = 'owner@alpha.test';
  const s1 = await ppost('/op/login', { email: stranger });
  const same = (await ppost('/op/login', { email: 'nobody@nowhere.test' })).body;
  check('B1 non-operator address: same neutral answer, and no link is created', s1.status === 200 && /on its way/.test(s1.body) && (await devLinks(`email=${stranger}`)).length === 0, `${s1.status}`);
  check('B1b unknown address gets the identical page (cannot learn who the operators are)', s1.body === same);

  // The dev server keeps captured links in memory across runs, so count only the ones this run creates.
  const loginsBefore = (await devLinks(`email=${OPERATOR}&kind=login`)).length;
  const s2 = await ppost('/op/login', { email: OPERATOR });
  const links = (await devLinks(`email=${OPERATOR}&kind=login`)).slice(loginsBefore);
  check('B2 operator address: neutral answer and exactly one captured link', s2.status === 200 && /on its way/.test(s2.body) && links.length === 1, `${links.length} link(s)`);
  const url = links[0]?.url ?? '';
  const token = tokenOf(url);
  check('B2b link points at the console on the platform host (/op/verify)', url.startsWith('http://platform.localhost:8787/op/verify?token='), url.slice(0, 60));

  const again = await ppost('/op/login', { email: OPERATOR });
  check('B3 a second request inside the cooldown is answered the same and sends no second link', again.status === 200 && (await devLinks(`email=${OPERATOR}&kind=login`)).length === loginsBefore + 1);

  const preview = await pget(`/op/verify?token=${encodeURIComponent(token)}`);
  check('B4 GET shows a confirmation button and does not spend the link or set a cookie', preview.status === 200 && /Continue/.test(preview.body) && !cookieOf(preview, 'platform_session'), `${preview.status}`);

  const tampered = await ppost('/op/verify', { token: token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa') });
  check('B5 tampered link is rejected, no cookie', INVALID.test(tampered.body) && !cookieOf(tampered, 'platform_session'));

  const inviteResp = await spost('alpha', '/api/dev-auth', { action: 'invite', email: OPERATOR, role: 'owner' });
  const storeToken = tokenOf(JSON.parse(inviteResp.body).url);
  const foreign = await ppost('/op/verify', { token: storeToken });
  check("B6 a store's invite link (signed for alpha) is rejected on the platform host", INVALID.test(foreign.body) && !cookieOf(foreign, 'platform_session'));

  const ok = await ppost('/op/verify', { token });
  cookie = cookieOf(ok, 'platform_session');
  const raw = rawCookie(ok, 'platform_session');
  check('B7 POST spends the link: 303 to /op and a platform_session cookie', ok.status === 303 && ok.headers.location === '/op' && !!cookie, `${ok.status} ${ok.headers.location}`);
  check('B7b cookie is HttpOnly, SameSite=Lax, scoped to Path=/op and has NO Domain (host-only)', /HttpOnly/i.test(raw) && /SameSite=Lax/i.test(raw) && /Path=\/op(;|$)/i.test(raw) && !/Domain=/i.test(raw), raw.replace(/=[^;]{20,};/, '=<...>;'));

  const reuse = await ppost('/op/verify', { token });
  check('B8 the same link cannot be used twice', INVALID.test(reuse.body) && !cookieOf(reuse, 'platform_session'));
}

// ── C. the list ─────────────────────────────────────────────────────────────────────────────────────────────────
{
  const html = await pget('/op', cookie);
  const d = await dash(cookie);
  check('C1 dashboard is 200 for the operator', html.status === 200 && d.operator === OPERATOR, `${html.status}`);
  for (const slug of ['alpha', 'beta', 'gamma']) {
    const s = d.stores.find((x) => x.slug === slug);
    check(
      `C2 ${slug} is listed with hostnames, status, currency, theme, shard and created date`,
      !!s && s.hostnames[0] === `${slug}.localhost` && s.status === 'active' && /^[a-z]{3}$/.test(s.currency) && /^[a-z0-9-]+$/.test(s.themeId) && s.dbBinding === 'DB_POOL' && s.source === 'registry' && /^\d{4}-\d{2}-\d{2}$/.test(s.createdAt),
      s ? `${s.hostnames} ${s.status} ${s.currency} ${s.themeId} ${s.dbBinding} ${s.createdAt}` : 'missing',
    );
    check(`C3 ${slug} appears in the HTML table`, new RegExp(`data-slug="${slug}"`).test(html.body) && html.body.includes(`${slug}.localhost`));
  }
  check('C4 one pooled database holds every store (d1.used is 1, whatever the number of stores)', d.d1.used === 1, JSON.stringify(d.d1));
  for (const col of ['Slug', 'Domain', 'Status', 'Currency', 'Theme', 'Created']) {
    check(`C5 table has a "${col}" column`, html.body.includes(`>${col}</th>`));
  }
  // Every form on the page posts to /op, never to the retired /platform.
  check('C6 the page links and posts to /op, not /platform', !/(action|href)="\/platform/.test(html.body) && /action="\/op/.test(html.body));
}

// ── D. create a store from the dashboard ───────────────────────────────────────────────────────────────────────────
const created = [];
const newStoreFields = (slug, extra = {}) => ({ action: 'create', slug, store_name: `${slug} Store`, owner_email: `owner@${slug}.test`, currency: 'eur', hostname: `${slug}.localhost`, ...extra });
let mk1;
{
  mk1 = `mk${suffix}`;
  const before = await dash(cookie);
  const { r, body } = await act(newStoreFields(mk1), cookie);
  const job = body?.job;
  const stepList = job ? job.steps.map((s) => `${s.name}:${s.status}`).join() : `${r.status}`;
  check('D1 create: job done, all three steps ok, in order (validate, register, invite)', r.status === 200 && job?.status === 'done' && stepList === 'validate:ok,register:ok,invite:ok', stepList);
  check('D2 the owner invite link is returned once, as /app/verify on the store host', /^http:\/\/mk\w+\.localhost:8787\/app\/verify\?token=/.test(body?.inviteUrl ?? ''), (body?.inviteUrl ?? '').slice(0, 55));
  const after = await dash(cookie);
  const row = after.stores.find((s) => s.slug === mk1);
  check('D3 the new store is in the list, from the registry, on the pooled shard, currency as given', !!row && row.source === 'registry' && row.status === 'active' && row.dbBinding === 'DB_POOL' && row.currency === 'eur' && row.hostnames[0] === `${mk1}.localhost`, JSON.stringify(row));
  check('D4 creating a store did not add a database (still one pooled D1)', after.d1.used === before.d1.used, `${before.d1.used} -> ${after.d1.used}`);
  const stored = after.jobs.find((j) => j.id === job?.id);
  check('D5 the stored job keeps the steps but NOT the invite token', !!stored && stored.steps.length === 3 && !stored.result.inviteUrl && !!stored.result.inviteNonce);
  const hostUp = await req(base, '/', { host: `${mk1}.localhost:8787` });
  check('D6 the new store is served at once (no redeploy): its host is not 404', hostUp.status !== 404, `${hostUp.status}`);
  const admin = await req(base, '/app/login', { host: `${mk1}.localhost:8787` });
  check('D6b ...and its admin sign-in is at /app/login', admin.status === 200, `${admin.status}`);
  check('D7 its owner invite is pending in the list', (after.invites[mk1] ?? []).some((i) => i.email === `owner@${mk1}.test` && i.role === 'owner'));
  created.push(mk1);

  for (const [label, fields, expect] of [
    ['duplicate slug', newStoreFields(mk1, { hostname: `other${suffix}.localhost` }), /already taken/],
    ['duplicate hostname', newStoreFields(`dup${suffix}`, { hostname: `${mk1}.localhost` }), /already used/],
    ['platform hostname', newStoreFields(`plat${suffix}`, { hostname: 'platform.localhost' }), /already used/],
    ['reserved slug', newStoreFields('platform'), /reserved/],
    ['bad slug', newStoreFields('Bad Slug!'), /Slug/],
    ['bad email', newStoreFields(`be${suffix}`, { owner_email: 'nope' }), /email/],
  ]) {
    const res = await act(fields, cookie);
    check(`D11 create refused: ${label}`, !!res.body?.error && expect.test(res.body.error) && !res.body.job, res.body?.error ?? `${res.r.status}`);
  }
  const unchanged = await dash(cookie);
  check('D12 refused creates made no store and no job', unchanged.stores.length === after.stores.length && unchanged.jobs.length === after.jobs.length, `${unchanged.stores.length} stores, ${unchanged.jobs.length} jobs`);
}

// ── E. many stores, one database ───────────────────────────────────────────────────────────────────────────────────
{
  const before = await dash(cookie);
  const slug = `e2${suffix}`;
  const { body } = await act(newStoreFields(slug), cookie);
  const after = await dash(cookie);
  check('E1 a second created store is also done at once (there is no account cap to hit or acknowledge)', body?.job?.status === 'done', `${body?.job?.status}`);
  check('E2 stores +1, databases unchanged', after.stores.length === before.stores.length + 1 && after.d1.used === before.d1.used, `${before.stores.length}->${after.stores.length} stores, ${after.d1.used} db`);
  created.push(slug);
}

// ── F. owner invites: send, accept, resend, revoke ──────────────────────────────────────────────────────────────────
let alphaOwner = null;
{
  // An invite signed by the Node tool (tools/lib/links.mjs, the same signer scripts/add-store.mjs --owner uses) and recorded
  // in the pooled database is accepted by the Worker: the two signers agree.
  const cli = issueInvite({ slug: 'gamma', email: 'owner@gamma.test', role: 'owner' });
  const res = await spost('gamma', '/app/verify', { token: tokenOf(cli.url) });
  const sess = cookieOf(res, 'admin_session');
  const adminPage = sess ? await sget('gamma', '/app', sess) : null;
  check('F1 an invite made by the Node signer (row inserted into DB_POOL) is accepted by the Worker', res.status === 303 && !!sess && adminPage?.status === 200, `${res.status} /app ${adminPage?.status}`);
  const user = d1Row('gamma', "SELECT email, role FROM admin_users WHERE tenant_id = :tenant AND email = 'owner@gamma.test'");
  check("F1b it created the owner user in gamma's own rows", user?.role === 'owner', JSON.stringify(user));

  // Send an owner invite for alpha from the dashboard, then accept it on alpha's host.
  const send = await act({ action: 'resend_invite', slug: 'alpha', email: 'new.owner@alpha.test' }, cookie);
  const url = send.body?.inviteUrl ?? '';
  check("F2 dashboard issues an owner invite for alpha (a /app/verify link on alpha's host)", url.startsWith('http://alpha.localhost:8787/app/verify?token='), url.slice(0, 55));
  const listed = (await dash(cookie)).invites.alpha ?? [];
  check('F3 the pending invite is listed with role owner', listed.some((i) => i.email === 'new.owner@alpha.test' && i.role === 'owner'));
  check('F3b the dev link capture holds it (the "sent" email)', (await devLinks('slug=alpha&kind=invite&email=new.owner@alpha.test')).length >= 1);
  const accepted = await spost('alpha', '/app/verify', { token: tokenOf(url) });
  alphaOwner = cookieOf(accepted, 'admin_session');
  const adminHome = alphaOwner ? await sget('alpha', '/app', alphaOwner) : null;
  check('F4 accepting it on alpha creates the owner and signs them in (303, cookie, /app 200)', accepted.status === 303 && !!alphaOwner && adminHome?.status === 200, `${accepted.status} ${adminHome?.status}`);
  const user2 = d1Row('alpha', "SELECT role, status FROM admin_users WHERE tenant_id = :tenant AND email = 'new.owner@alpha.test'");
  check("F4b the user row exists in alpha's rows with role owner", user2?.role === 'owner' && user2.status === 'active', JSON.stringify(user2));
  const reuse = await spost('alpha', '/app/verify', { token: tokenOf(url) });
  check('F5 an accepted invite cannot be accepted again', INVALID.test(reuse.body) && !cookieOf(reuse, 'admin_session'));
  check('F5b the accepted invite left the pending list', !((await dash(cookie)).invites.alpha ?? []).some((i) => i.email === 'new.owner@alpha.test'));

  // Resend replaces the old pending invite for the same address.
  const first = (await act({ action: 'resend_invite', slug: 'beta', email: 'resend@beta.test' }, cookie)).body?.inviteUrl;
  const second = (await act({ action: 'resend_invite', slug: 'beta', email: 'resend@beta.test' }, cookie)).body?.inviteUrl;
  const pendingBeta = ((await dash(cookie)).invites.beta ?? []).filter((i) => i.email === 'resend@beta.test');
  check('F6 resend: only the newest invite for that address is pending', !!first && !!second && first !== second && pendingBeta.length === 1, `${pendingBeta.length} pending`);
  const oldTry = await spost('beta', '/app/verify', { token: tokenOf(first) });
  check('F6b the older invite no longer works', INVALID.test(oldTry.body) && !cookieOf(oldTry, 'admin_session'));

  // Revoke.
  const nonce = pendingBeta[0]?.nonce;
  const rev = await act({ action: 'revoke_invite', slug: 'beta', nonce }, cookie);
  check('F7 revoke from the dashboard succeeds', rev.body?.notice === 'Invitation revoked.', rev.body?.error ?? rev.body?.notice ?? `${rev.r.status}`);
  const revTry = await spost('beta', '/app/verify', { token: tokenOf(second) });
  check('F7b a revoked invite cannot be accepted', INVALID.test(revTry.body) && !cookieOf(revTry, 'admin_session'));
  const revAgain = await act({ action: 'revoke_invite', slug: 'beta', nonce }, cookie);
  check('F7c revoking it a second time reports it is already gone', !!revAgain.body?.error);

  // A store created from the dashboard takes the same resend / revoke.
  const m1 = (await act({ action: 'resend_invite', slug: mk1, email: `owner@${mk1}.test` }, cookie)).body;
  const mPending = ((await dash(cookie)).invites[mk1] ?? []).filter((i) => i.email === `owner@${mk1}.test`);
  check('F8 created store: resend leaves exactly one pending owner invite', !!m1?.inviteUrl && mPending.length === 1, `${mPending.length}`);
  const mRev = await act({ action: 'revoke_invite', slug: mk1, nonce: mPending[0]?.nonce }, cookie);
  check('F8b created store: revoke clears it', mRev.body?.notice === 'Invitation revoked.' && ((await dash(cookie)).invites[mk1] ?? []).length === 0);

  const bad = await act({ action: 'resend_invite', slug: 'nope', email: 'a@b.co' }, cookie);
  check('F9 invite for an unknown store is refused', /No such store/.test(bad.body?.error ?? ''));
}

// ── G. jump ─────────────────────────────────────────────────────────────────────────────────────────────────────────
let expiryToken = null;
let expiryIssuedAt = 0;
{
  const mint = async (slug) => (await act({ action: 'jump', slug }, cookie)).body?.url;
  const unknown = await act({ action: 'jump', slug: 'nosuchstore' }, cookie);
  check('G0 jump into a store that is not in the registry is refused', /not active in this registry/.test(unknown.body?.error ?? ''), unknown.body?.error ?? '');

  const redirect = await ppost('/op', { action: 'jump', slug: 'alpha' }, cookie);
  check("G1 the Jump button answers 303 to alpha's own host (/app/jump) with a token, and drops the referrer", redirect.status === 303 && /^http:\/\/alpha\.localhost:8787\/app\/jump\?token=/.test(redirect.headers.location ?? '') && redirect.headers['referrer-policy'] === 'no-referrer', `${redirect.status} ${(redirect.headers.location ?? '').slice(0, 48)}`);
  const redirectUrl = redirect.headers.location;

  // Mint the token whose expiry is tested at the end, so the 60 s wait overlaps the other checks.
  expiryToken = await mint('alpha');
  expiryIssuedAt = Date.now();

  const use = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(redirectUrl))}`, { host: HOST('alpha') });
  const sess = cookieOf(use, 'admin_session');
  const raw = rawCookie(use, 'admin_session');
  check('G2 alpha exchanges the token: 303 to /app and its OWN admin_session cookie', use.status === 303 && use.headers.location === '/app' && !!sess, `${use.status} ${use.headers.location}`);
  check('G2b that cookie is host-only (no Domain), HttpOnly, SameSite=Lax, Path=/app', /HttpOnly/i.test(raw) && /SameSite=Lax/i.test(raw) && /Path=\/app(;|$)/i.test(raw) && !/Domain=/i.test(raw), raw.replace(/=[^;]{20,};/, '=<...>;'));
  check('G2c the jump response is not cached and sends no referrer', /no-store/.test(use.headers['cache-control'] ?? '') && use.headers['referrer-policy'] === 'no-referrer');
  const adminPage = await sget('alpha', '/app', sess);
  const usersPage = await sget('alpha', '/app/users', sess);
  const settingsPage = await sget('alpha', '/app/settings', sess);
  check('G3 the session has role platform: /app, /app/users and /app/settings are 200', adminPage.status === 200 && usersPage.status === 200 && settingsPage.status === 200, `${adminPage.status} ${usersPage.status} ${settingsPage.status}`);

  const betaTry = await sget('beta', '/app', sess);
  check("G4 alpha's cookie does not work on beta (redirect to sign-in)", betaTry.status === 303 && betaTry.headers.location === '/app/login', `${betaTry.status}`);
  const gammaTry = await sget('gamma', '/app', sess);
  check("G4b alpha's cookie does not work on gamma", gammaTry.status === 303 && gammaTry.headers.location === '/app/login', `${gammaTry.status}`);
  const onPlatform = await pget('/op', sess.replace('admin_session=', 'platform_session='));
  check("G4c alpha's session value presented as a platform cookie is not accepted", onPlatform.status === 303 && onPlatform.headers.location === '/op/login', `${onPlatform.status}`);
  const noPlatformCookieOnStore = await sget('alpha', '/app', cookie);
  check('G4d the platform cookie sent to alpha is ignored (different cookie name, different key)', noPlatformCookieOnStore.status === 303, `${noPlatformCookieOnStore.status}`);

  const reuse = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(redirectUrl))}`, { host: HOST('alpha') });
  check('G5 the same token cannot be used twice (403, no cookie)', reuse.status === 403 && !cookieOf(reuse, 'admin_session'), `${reuse.status}`);

  const forAlpha = await mint('alpha');
  const onBeta = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(forAlpha))}`, { host: HOST('beta') });
  check('G6 a token minted for alpha is rejected by beta (slug-bound)', onBeta.status === 403 && !cookieOf(onBeta, 'admin_session'), `${onBeta.status}`);
  const stillGood = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(forAlpha))}`, { host: HOST('alpha') });
  check('G6b ...and was not spent by that attempt: alpha still accepts it', stillGood.status === 303 && !!cookieOf(stillGood, 'admin_session'), `${stillGood.status}`);
  const forBeta = await mint('beta');
  const onAlpha = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(forBeta))}`, { host: HOST('alpha') });
  check('G6c a token minted for beta is rejected by alpha', onAlpha.status === 403 && !cookieOf(onAlpha, 'admin_session'), `${onAlpha.status}`);

  const asLogin = await spost('alpha', '/app/verify', { token: tokenOf(await mint('alpha')) });
  check('G7 a jump token is not a sign-in link: /app/verify rejects it', INVALID.test(asLogin.body) && !cookieOf(asLogin, 'admin_session'));

  const forgedExpired = signJumpToken({ slug: 'alpha', ttlSeconds: -5 });
  const fe = await req(base, `/app/jump?token=${encodeURIComponent(forgedExpired)}`, { host: HOST('alpha') });
  check('G8 a correctly signed but already-expired token is rejected', fe.status === 403, `${fe.status}`);
  const forgedUnknown = signJumpToken({ slug: 'alpha', ttlSeconds: 60 });
  const fu = await req(base, `/app/jump?token=${encodeURIComponent(forgedUnknown)}`, { host: HOST('alpha') });
  check("G9 a correctly signed token with no row in alpha's rows is rejected (needs the dashboard to issue it)", fu.status === 403, `${fu.status}`);
  const junk = await req(base, '/app/jump?token=not-a-token', { host: HOST('alpha') });
  const none = await req(base, '/app/jump', { host: HOST('alpha') });
  check('G10 junk or missing token: 403', junk.status === 403 && none.status === 403, `${junk.status}/${none.status}`);

  const row = d1Row('alpha', "SELECT COUNT(*) AS n, MAX(actor_email) AS who, MAX(actor_role) AS role FROM admin_audit WHERE tenant_id = :tenant AND action = 'store_jump'");
  check("G11 every successful jump is in alpha's admin_audit (store_jump, operator email, role platform)", Number(row?.n) >= 2 && row.who === OPERATOR && row.role === 'platform', JSON.stringify(row));
  const activity = (await dash(cookie)).audit;
  check('G12 each issued token is in the platform activity list (jump_issued)', activity.filter((a) => a.action === 'jump_issued').length >= 5, `${activity.filter((a) => a.action === 'jump_issued').length} entries`);
  const noPlatformKeyLeak = !JSON.stringify(await dash(cookie)).includes('token=');
  check('G13 the dashboard data never contains a token (invite and jump tokens are shown once, not stored)', noPlatformKeyLeak);

  // The retired jump path still works as a redirect (an old emailed or bookmarked link keeps working).
  const oldJump = await req(base, '/admin/jump?token=abc', { host: HOST('alpha') });
  check('G15 the retired /admin/jump redirects to /app/jump (query kept)', oldJump.status === 301 && oldJump.headers.location === '/app/jump?token=abc', `${oldJump.status} ${oldJump.headers.location}`);
}

// ── H. who gets in ──────────────────────────────────────────────────────────────────────────────────────────────────
{
  for (const role of ['owner', 'staff']) {
    const forged = `platform_session=${signPlatformCookie({ role })}`;
    const page = await pget('/op', forged);
    const post = await ppost('/op', newStoreFields(`h${role}${suffix}`), forged, JSON_ACCEPT);
    const after = await dash(cookie);
    check(`H1 a validly signed "${role}" session gets 403 on the dashboard page`, page.status === 403 && /can't open the platform dashboard/.test(page.body), `${page.status}`);
    check('H1b ...and 403 on a create POST, which creates nothing', post.status === 403 && !after.stores.some((s) => s.slug === `h${role}${suffix}`), `${post.status}`);
  }
  const wrongKey = await pget('/op', `platform_session=${signPlatformCookie({ secret: 'not-the-secret' })}`);
  check('H2 a session signed with the wrong key redirects to sign-in', wrongKey.status === 303 && wrongKey.headers.location === '/op/login', `${wrongKey.status}`);
  const expired = await pget('/op', `platform_session=${signPlatformCookie({ ttlSeconds: -10 })}`);
  check('H3 an expired platform session redirects to sign-in', expired.status === 303, `${expired.status}`);
  const stranger = await pget('/op', `platform_session=${signPlatformCookie({ email: 'someone.else@tulid.test' })}`);
  check('H4 a correctly signed session for an address that is not in PLATFORM_ADMINS redirects to sign-in', stranger.status === 303, `${stranger.status}`);
  if (alphaOwner) {
    const asAdmin = await pget('/op', alphaOwner);
    const asPlatform = await pget('/op', alphaOwner.replace('admin_session=', 'platform_session='));
    check("H5 a real alpha owner's session cookie (either name) does not open the dashboard", asAdmin.status === 303 && asPlatform.status === 303, `${asAdmin.status}/${asPlatform.status}`);
    const apiTry = await ppost('/op', newStoreFields(`h5${suffix}`), alphaOwner.replace('admin_session=', 'platform_session='), JSON_ACCEPT);
    check('H5b ...and cannot create a store with it', apiTry.status === 303 && !(await dash(cookie)).stores.some((s) => s.slug === `h5${suffix}`));
  }

  // Expiry of a real jump token: 60 seconds.
  const waitMs = 62_000 - (Date.now() - expiryIssuedAt);
  if (waitMs > 0) {
    console.log(`(waiting ${Math.ceil(waitMs / 1000)} s for the jump token to pass its 60 s lifetime)`);
    await sleep(waitMs);
  }
  const late = await req(base, `/app/jump?token=${encodeURIComponent(tokenOf(expiryToken))}`, { host: HOST('alpha') });
  check('G14 an unused jump token is rejected after 60 seconds', late.status === 403 && !cookieOf(late, 'admin_session'), `${late.status}, ${Math.round((Date.now() - expiryIssuedAt) / 1000)} s after issue`);

  // Sign out everywhere ends every operator session; a new link gives a new one.
  const out = await ppost('/op/logout', { everywhere: '1' }, cookie);
  check('H6 sign out everywhere: 303 to sign-in and the cookie is cleared', out.status === 303 && out.headers.location === '/op/login');
  const dead = await pget('/op', cookie);
  check('H6b the old session no longer works anywhere (credential version moved on)', dead.status === 303 && dead.headers.location === '/op/login', `${dead.status}`);
  await ppost('/api/dev-platform', { action: 'reset' }); // clears the sign-in cooldown
  await ppost('/op/login', { email: OPERATOR });
  const fresh = (await devLinks(`email=${OPERATOR}&kind=login`)).at(-1);
  const verified = await ppost('/op/verify', { token: tokenOf(fresh.url) });
  const newCookie = cookieOf(verified, 'platform_session');
  const back = newCookie ? await pget('/op', newCookie) : null;
  check('H7 signing in again after that works', verified.status === 303 && back?.status === 200, `${verified.status} ${back?.status}`);
}

// The stores created above are real rows in the local pooled database (section D), so remove them: left behind they would
// pile up on every run and crowd the cron rotation. Only the rows a freshly created store has are deleted.
for (const slug of created) {
  if (!/^[a-z0-9]+$/.test(slug)) continue;
  d1(
    `DELETE FROM auth_tokens WHERE tenant_id = '${slug}'; DELETE FROM admin_audit WHERE tenant_id = '${slug}'; ` +
      `DELETE FROM settings WHERE tenant_id = '${slug}'; DELETE FROM tenant_hostnames WHERE tenant_id = '${slug}'; ` +
      `DELETE FROM tenants WHERE id = '${slug}';`,
  );
}

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'platform-check.json'), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(`\n${checks.length} checks, ${checks.filter((c) => c.ok).length} passed`);
console.log(failed.length === 0 ? 'PLATFORM CHECK: PASS' : `PLATFORM CHECK: FAIL (${failed.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);
