// Platform dashboard checks (M1 phase 5B), against a running `wrangler dev` of this build with BENCH_ENABLED=1 in
// dist/server/.dev.vars (links are captured instead of emailed), PLATFORM_ADMINS=operator@tulid.test, and the stores
// alpha, beta and gamma migrated and seeded.
//
//   node tools/platform-check.mjs [--base http://127.0.0.1:8787] [--quiet]
//
// What it proves, in order:
//   A  access: the platform host needs an operator session; store hosts never serve /platform; lookalike hosts 404
//   B  operator sign-in by single-use emailed link (captured), host-only cookie, cooldown, tampered / foreign links
//   C  the dashboard lists alpha, beta and gamma with slug, hostnames, status, currency, theme, D1 binding, created date,
//      and shows "D1 used: N/10"
//   D  a store created through the MOCK provisioner: six steps recorded, shown in the list, owner invite stored
//   E  the 10-database cap with 7, 8, 9 and 10 existing databases (dev-only simulation field)
//   F  owner invites: send, accept, resend (replaces the old one), revoke; the invite the CLI (scripts/add-store.mjs,
//      local mode) made for gamma is accepted by the Worker (so the Node signer and the Worker agree)
//   G  jump into a store's admin: host-only cookie with role platform, single use, slug bound, 60 s expiry, audited
//   H  owner / staff / forged / expired / revoked sessions never see the dashboard (403 or sign-in redirect)
// Re-runnable: it resets the platform KV state first (dev route). Run it BEFORE tools/isolation-check.mjs on a fresh
// setup, because that check clears gamma's auth tables, including the CLI invite section F accepts (then reported as SKIP).
// Exit code 0 only if every check passes. Results: .spike/platform-check.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FORM_HEADERS, form, noKeepAlive, req, waitForServer } from './lib/req.mjs';
import { d1Row, root, signJumpToken, signPlatformCookie } from './lib/links.mjs';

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
const dash = async (cookie) => JSON.parse((await pget('/platform', cookie, JSON_ACCEPT)).body);
const act = async (fields, cookie) => {
  const r = await ppost('/platform', fields, cookie, JSON_ACCEPT);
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
const binding = (slug) => JSON.parse(readFileSync(join(root, 'src', 'features', 'tenant', 'tenants.json'), 'utf8')).tenants.find((t) => t.slug === slug).dbBinding;

await waitForServer(base);
const suffix = Date.now().toString(36).slice(-5);

// ── A. access control ───────────────────────────────────────────────────────────────────────────────────────────
{
  const r = await pget('/platform');
  check('A1 platform host, no session: /platform redirects to /platform/login', r.status === 303 && r.headers.location === '/platform/login', `${r.status} ${r.headers.location}`);
  const root1 = await pget('/');
  check('A2 platform host: / redirects to /platform', root1.status === 303 && root1.headers.location === '/platform', `${root1.status} ${root1.headers.location}`);
  const api = await ppost('/platform', { action: 'create', slug: 'sneaky', store_name: 'x', owner_email: 'a@b.co', currency: 'usd', hostname: 'sneaky.localhost' });
  check('A3 platform host, no session: POST /platform does nothing (redirect to sign-in)', api.status === 303 && api.headers.location === '/platform/login', `${api.status}`);
  const login = await pget('/platform/login');
  check('A4 sign-in page is public and 200', login.status === 200 && /Platform sign in/.test(login.body), `${login.status}`);
  check('A5 platform responses are never cached (cache-control: no-store)', /no-store/.test(r.headers['cache-control'] ?? '') && /no-store/.test(login.headers['cache-control'] ?? ''), `${r.headers['cache-control']} / ${login.headers['cache-control']}`);
  for (const slug of ['alpha', 'beta', 'gamma']) {
    for (const path of ['/platform', '/platform/login', '/platform/verify', '/platform/logout', '/api/platform/stores']) {
      const x = await sget(slug, path);
      check(`A6 store host ${slug}: ${path} is 404`, x.status === 404, `${x.status}`);
    }
  }
  for (const h of ['platform.localhost.evil.com', 'xplatform.localhost', 'PLATFORM.localhost.']) {
    const x = await req(base, '/platform', { host: h });
    // 'PLATFORM.localhost.' is the same host once case and the trailing dot are normalised; the others are not.
    const expected = h === 'PLATFORM.localhost.' ? 303 : 404;
    check(`A7 host "${h}": /platform is ${expected}`, x.status === expected, `${x.status}`);
  }
  for (const path of ['/admin', '/products', '/cart', '/api/products', '/api/dev-bench', '/api/dev-tenants', '/api/dev-auth']) {
    const x = await pget(path);
    check(`A8 platform host serves no storefront or store admin: ${path} is 404`, x.status === 404, `${x.status}`);
  }
  const cross = await req(base, '/platform/login', { method: 'POST', host: PH, headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://evil.example' }, body: form({ email: OPERATOR }) });
  check('A9 cross-site POST to the platform host is 403', cross.status === 403, `${cross.status}`);
}

// ── reset, then B. operator sign-in ─────────────────────────────────────────────────────────────────────────────
// (the reset route is only reachable with a Host of the platform entry and BENCH_ENABLED=1)
{
  const r = await ppost('/api/dev-platform', { action: 'reset' });
  if (r.status !== 200) {
    console.error(`/api/dev-platform answered ${r.status}. Is BENCH_ENABLED=1 in dist/server/.dev.vars and is this the 5B build?`);
    process.exit(1);
  }
}
let cookie = null;
{
  const stranger = 'owner@alpha.test';
  const s1 = await ppost('/platform/login', { email: stranger });
  const same = (await ppost('/platform/login', { email: 'nobody@nowhere.test' })).body;
  check('B1 non-operator address: same neutral answer, and no link is created', s1.status === 200 && /on its way/.test(s1.body) && (await devLinks(`email=${stranger}`)).length === 0, `${s1.status}`);
  check('B1b unknown address gets the identical page (cannot learn who the operators are)', s1.body === same);

  const s2 = await ppost('/platform/login', { email: OPERATOR });
  const links = await devLinks(`email=${OPERATOR}&kind=login`);
  check('B2 operator address: neutral answer and exactly one captured link', s2.status === 200 && /on its way/.test(s2.body) && links.length === 1, `${links.length} link(s)`);
  const url = links[0]?.url ?? '';
  const token = tokenOf(url);
  check('B2b link points at the platform host', url.startsWith('http://platform.localhost:8787/platform/verify?token='), url.slice(0, 60));

  const again = await ppost('/platform/login', { email: OPERATOR });
  check('B3 a second request inside the cooldown is answered the same and sends no second link', again.status === 200 && (await devLinks(`email=${OPERATOR}&kind=login`)).length === 1);

  const preview = await pget(`/platform/verify?token=${encodeURIComponent(token)}`);
  check('B4 GET shows a confirmation button and does not spend the link or set a cookie', preview.status === 200 && /Continue/.test(preview.body) && !cookieOf(preview, 'platform_session'), `${preview.status}`);

  const tampered = await ppost('/platform/verify', { token: token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa') });
  check('B5 tampered link is rejected, no cookie', /invalid, expired, or already used/.test(tampered.body) && !cookieOf(tampered, 'platform_session'));

  const inviteResp = await spost('alpha', '/api/dev-auth', { action: 'invite', email: OPERATOR, role: 'owner' });
  const storeToken = tokenOf(JSON.parse(inviteResp.body).url);
  const foreign = await ppost('/platform/verify', { token: storeToken });
  check("B6 a store's invite link (signed for alpha) is rejected on the platform host", /invalid, expired, or already used/.test(foreign.body) && !cookieOf(foreign, 'platform_session'));

  const ok = await ppost('/platform/verify', { token });
  cookie = cookieOf(ok, 'platform_session');
  const raw = rawCookie(ok, 'platform_session');
  check('B7 POST spends the link: 303 to /platform and a platform_session cookie', ok.status === 303 && ok.headers.location === '/platform' && !!cookie, `${ok.status}`);
  check('B7b cookie is HttpOnly, SameSite=Lax, Path=/ and has NO Domain (host-only)', /HttpOnly/i.test(raw) && /SameSite=Lax/i.test(raw) && /Path=\//i.test(raw) && !/Domain=/i.test(raw), raw.replace(/=[^;]{20,};/, '=<...>;'));

  const reuse = await ppost('/platform/verify', { token });
  check('B8 the same link cannot be used twice', /invalid, expired, or already used/.test(reuse.body) && !cookieOf(reuse, 'platform_session'));
}

// ── C. the list ─────────────────────────────────────────────────────────────────────────────────────────────────
{
  const html = await pget('/platform', cookie);
  const d = await dash(cookie);
  check('C1 dashboard is 200 for the operator', html.status === 200 && d.operator === OPERATOR, `${html.status}`);
  for (const slug of ['alpha', 'beta', 'gamma']) {
    const s = d.stores.find((x) => x.slug === slug);
    check(
      `C2 ${slug} is listed with hostnames, status, currency, theme, D1 binding and created date`,
      !!s && s.hostnames[0] === `${slug}.localhost` && s.status === 'active' && /^[a-z]{3}$/.test(s.currency) && s.themeId === 'essentials' && /^DB_/.test(s.dbBinding) && /^\d{4}-\d{2}-\d{2}$/.test(s.createdAt),
      s ? `${s.hostnames} ${s.status} ${s.currency} ${s.themeId} ${s.dbBinding} ${s.createdAt}` : 'missing',
    );
    check(`C3 ${slug} appears in the HTML table`, new RegExp(`data-slug="${slug}"`).test(html.body) && html.body.includes(`${slug}.localhost`) && html.body.includes(`tulid-${slug}`));
  }
  check('C4 counter reads "D1 used: 3/10" (3 stores, no mock databases yet)', d.d1.used === 3 && d.d1.limit === 10 && /D1 used:\s*3\/10/.test(html.body.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')), JSON.stringify(d.d1));
  for (const col of ['Slug', 'Hostnames', 'Status', 'Currency', 'Theme', 'D1 binding', 'Created']) {
    check(`C5 table has a "${col}" column`, html.body.includes(`>${col}</th>`));
  }
}

// ── D. create through the mock provisioner ─────────────────────────────────────────────────────────────────────────
const created = [];
const newStoreFields = (slug, extra = {}) => ({ action: 'create', slug, store_name: `${slug} Store`, owner_email: `owner@${slug}.test`, currency: 'eur', hostname: `${slug}.localhost`, ...extra });
let mk1;
{
  mk1 = `mk${suffix}`;
  const before = await dash(cookie);
  const { r, body } = await act(newStoreFields(mk1), cookie);
  const job = body?.job;
  check('D1 create (mock): job done, all six steps ok, in order', r.status === 200 && job?.status === 'done' && job.steps.map((s) => `${s.name}:${s.status}`).join() === 'cap_check:ok,create_d1:ok,migrate:ok,register:ok,redeploy:ok,invite:ok', job ? job.steps.map((s) => `${s.name}:${s.status}`).join() : `${r.status}`);
  check('D2 the database is named tulid-<slug> and the binding DB_<SLUG>', job?.steps[1].detail?.name === `tulid-${mk1}` && job?.result.binding === `DB_${mk1.toUpperCase()}`, `${job?.steps[1].detail?.name} ${job?.result.binding}`);
  check('D3 the location hint recorded for the database is apac', job?.steps[1].detail?.locationHint === 'apac');
  check('D4 all migrations were run on the new database', Number(job?.steps[2].detail?.applied) >= 40, `${job?.steps[2].detail?.applied} applied`);
  check('D5 the owner invite link is returned once, for the store host', /^http:\/\/mk\w+\.localhost:8787\/admin\/verify\?token=/.test(body?.inviteUrl ?? ''), (body?.inviteUrl ?? '').slice(0, 50));
  const after = await dash(cookie);
  const row = after.stores.find((s) => s.slug === mk1);
  check('D6 the new store is in the list (marked mock-only, not served)', !!row && row.source === 'mock' && row.served === false && row.status === 'active' && row.dbBinding === `DB_${mk1.toUpperCase()}` && row.currency === 'eur', JSON.stringify(row));
  check('D7 the D1 counter went up by one', after.d1.used === before.d1.used + 1, `${before.d1.used} -> ${after.d1.used}`);
  const stored = after.jobs.find((j) => j.id === job?.id);
  check('D8 the stored job keeps the steps but NOT the invite token', !!stored && stored.steps.length === 6 && !stored.result.inviteUrl && !!stored.result.inviteNonce);
  const hostUp = await req(base, '/', { host: `${mk1}.localhost:8787` });
  check('D9 a mock-created store is not served (its host is still unknown: 404)', hostUp.status === 404, `${hostUp.status}`);
  check('D10 its owner invite is pending in the list', (after.invites[mk1] ?? []).some((i) => i.email === `owner@${mk1}.test` && i.role === 'owner'));
  created.push(mk1);

  for (const [label, fields, expect] of [
    ['duplicate slug', newStoreFields(mk1, { hostname: `other${suffix}.localhost` }), /already exists/],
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
  check('D12 refused creates made no store and no job', unchanged.d1.used === after.d1.used && unchanged.jobs.length === after.jobs.length, `${unchanged.d1.used} dbs, ${unchanged.jobs.length} jobs`);
}

// ── E. the 10-database cap ──────────────────────────────────────────────────────────────────────────────────────
{
  const count = async () => (await dash(cookie)).d1.used;
  // 7 existing: allowed outright.
  {
    const slug = `c7${suffix}`;
    const before = await count();
    const { body } = await act(newStoreFields(slug, { simulate_d1: '7' }), cookie);
    check('E1 with 7 databases: created, no warning', body?.job?.status === 'done' && body.job.steps[0].detail?.warned === false, `${body?.job?.status}`);
    check('E1b counter +1', (await count()) === before + 1);
    created.push(slug);
  }
  // 8 and 9 existing: blocked until acknowledged; nothing is created before that.
  for (const n of [8, 9]) {
    const slug = `c${n}${suffix}`;
    const before = await count();
    const { body } = await act(newStoreFields(slug, { simulate_d1: String(n) }), cookie);
    const job = body?.job;
    const mid = await dash(cookie);
    check(`E${n}a with ${n} databases: stops at cap_check with the warning (new one would be #${n + 1})`, job?.status === 'blocked' && job.stoppedAt === 'cap_check' && new RegExp(`database ${n + 1} of 10`).test(job.steps[0].error ?? ''), job?.steps[0].error ?? `${job?.status}`);
    check(`E${n}b nothing was created while waiting (counter and list unchanged, later steps pending)`, mid.d1.used === before && !mid.stores.some((s) => s.slug === slug) && job.steps.slice(1).every((s) => s.status === 'pending'));
    check(`E${n}c the dashboard offers the decision (Workers Paid vs shared-database refactor), nothing upgrades`, /Workers Paid/.test(job.steps[0].error) && /nothing upgrades automatically/.test(job.steps[0].error));
    const resumed = await act({ action: 'resume', job_id: job.id }, cookie);
    check(`E${n}d "Resume" without acknowledging stays blocked`, resumed.body?.job?.status === 'blocked');
    const ack = await act({ action: 'acknowledge', job_id: job.id }, cookie);
    check(`E${n}e after acknowledging, the store is created as database #${n + 1}`, ack.body?.job?.status === 'done' && (await count()) === before + 1, `${ack.body?.job?.status}`);
    created.push(slug);
  }
  // 10 existing: refused, nothing created, acknowledging does not help.
  {
    const slug = `c10${suffix}`;
    const before = await count();
    const { body } = await act(newStoreFields(slug, { simulate_d1: '10' }), cookie);
    const job = body?.job;
    check('E10a with 10 databases: refused at cap_check', job?.status === 'failed' && job.stoppedAt === 'cap_check' && /already has 10 of 10/.test(job.steps[0].error ?? '') && /Nothing was created/.test(job.steps[0].error ?? ''), job?.steps[0].error ?? '');
    const after = await dash(cookie);
    check('E10b no database, no store, no later step ran', after.d1.used === before && !after.stores.some((s) => s.slug === slug) && job.steps.slice(1).every((s) => s.status === 'pending'));
    const ack = await act({ action: 'acknowledge', job_id: job.id }, cookie);
    check('E10c acknowledging does not override the refusal', ack.body?.job?.status === 'failed' && (await count()) === before);
    const html = await pget('/platform', cookie);
    check('E10d the failed step and its reason are shown on the page', /cap_check/.test(html.body) && /Resume/.test(html.body));
  }
}

// ── F. owner invites: send, accept, resend, revoke ──────────────────────────────────────────────────────────────────
let alphaOwner = null;
{
  // The invite the CLI made for gamma (scripts/add-store.mjs local mode, Node signer) is accepted by the Worker.
  const file = join(root, '.platform', 'gamma-invite.txt');
  const pending = (await dash(cookie)).invites.gamma ?? [];
  if (existsSync(file) && pending.some((i) => i.email === 'owner@gamma.test')) {
    const url = readFileSync(file, 'utf8').trim();
    const res = await spost('gamma', '/admin/verify', { token: tokenOf(url) });
    const sess = cookieOf(res, 'admin_session');
    const admin = sess ? await sget('gamma', '/admin', sess) : null;
    check('F1 the CLI-made invite for gamma (Node signer, row inserted by the local provisioner) is accepted by the Worker', res.status === 303 && !!sess && admin?.status === 200, `${res.status} /admin ${admin?.status}`);
    const user = d1Row(binding('gamma'), "SELECT email, role FROM admin_users WHERE email = 'owner@gamma.test'");
    check('F1b it created the owner user in gamma\'s own database', user?.role === 'owner', JSON.stringify(user));
  } else {
    check('SKIP F1 the CLI-made gamma invite is not pending (already accepted or cleared by an earlier run)', true, 'skipped');
  }

  // Send an owner invite for alpha from the dashboard, then accept it on alpha's host.
  const send = await act({ action: 'resend_invite', slug: 'alpha', email: 'new.owner@alpha.test' }, cookie);
  const url = send.body?.inviteUrl ?? '';
  check('F2 dashboard issues an owner invite for alpha (link on alpha\'s host)', url.startsWith('http://alpha.localhost:8787/admin/verify?token='), url.slice(0, 50));
  const listed = (await dash(cookie)).invites.alpha ?? [];
  check('F3 the pending invite is listed with role owner', listed.some((i) => i.email === 'new.owner@alpha.test' && i.role === 'owner'));
  check('F3b the dev link capture holds it (the "sent" email)', (await devLinks('slug=alpha&kind=invite&email=new.owner@alpha.test')).length >= 1);
  const accepted = await spost('alpha', '/admin/verify', { token: tokenOf(url) });
  alphaOwner = cookieOf(accepted, 'admin_session');
  const adminPage = alphaOwner ? await sget('alpha', '/admin', alphaOwner) : null;
  check('F4 accepting it on alpha creates the owner and signs them in (303, cookie, /admin 200)', accepted.status === 303 && !!alphaOwner && adminPage?.status === 200, `${accepted.status} ${adminPage?.status}`);
  const user = d1Row(binding('alpha'), "SELECT role, status FROM admin_users WHERE email = 'new.owner@alpha.test'");
  check('F4b the user row exists in alpha\'s database with role owner', user?.role === 'owner' && user.status === 'active', JSON.stringify(user));
  const reuse = await spost('alpha', '/admin/verify', { token: tokenOf(url) });
  check('F5 an accepted invite cannot be accepted again', /invalid, expired, or already used/.test(reuse.body) && !cookieOf(reuse, 'admin_session'));
  check('F5b the accepted invite left the pending list', !((await dash(cookie)).invites.alpha ?? []).some((i) => i.email === 'new.owner@alpha.test'));

  // Resend replaces the old pending invite for the same address.
  const first = (await act({ action: 'resend_invite', slug: 'beta', email: 'resend@beta.test' }, cookie)).body?.inviteUrl;
  const second = (await act({ action: 'resend_invite', slug: 'beta', email: 'resend@beta.test' }, cookie)).body?.inviteUrl;
  const pendingBeta = ((await dash(cookie)).invites.beta ?? []).filter((i) => i.email === 'resend@beta.test');
  check('F6 resend: only the newest invite for that address is pending', !!first && !!second && first !== second && pendingBeta.length === 1, `${pendingBeta.length} pending`);
  const oldTry = await spost('beta', '/admin/verify', { token: tokenOf(first) });
  check('F6b the older invite no longer works', /invalid, expired, or already used/.test(oldTry.body) && !cookieOf(oldTry, 'admin_session'));

  // Revoke.
  const nonce = pendingBeta[0]?.nonce;
  const rev = await act({ action: 'revoke_invite', slug: 'beta', nonce }, cookie);
  check('F7 revoke from the dashboard succeeds', rev.body?.notice === 'Invitation revoked.', rev.body?.error ?? rev.body?.notice ?? `${rev.r.status}`);
  const revTry = await spost('beta', '/admin/verify', { token: tokenOf(second) });
  check('F7b a revoked invite cannot be accepted', /invalid, expired, or already used/.test(revTry.body) && !cookieOf(revTry, 'admin_session'));
  const revAgain = await act({ action: 'revoke_invite', slug: 'beta', nonce }, cookie);
  check('F7c revoking it a second time reports it is already gone', !!revAgain.body?.error);

  // Mock-store invites: resend and revoke work against the mock state too.
  const m1 = (await act({ action: 'resend_invite', slug: mk1, email: `owner@${mk1}.test` }, cookie)).body;
  const mPending = ((await dash(cookie)).invites[mk1] ?? []).filter((i) => i.email === `owner@${mk1}.test`);
  check('F8 mock store: resend leaves exactly one pending owner invite', !!m1?.inviteUrl && mPending.length === 1, `${mPending.length}`);
  const mRev = await act({ action: 'revoke_invite', slug: mk1, nonce: mPending[0]?.nonce }, cookie);
  check('F8b mock store: revoke clears it', mRev.body?.notice === 'Invitation revoked.' && ((await dash(cookie)).invites[mk1] ?? []).length === 0);

  const bad = await act({ action: 'resend_invite', slug: 'nope', email: 'a@b.co' }, cookie);
  check('F9 invite for an unknown store is refused', /No such store/.test(bad.body?.error ?? ''));
}

// ── G. jump ─────────────────────────────────────────────────────────────────────────────────────────────────────────
let expiryToken = null;
let expiryIssuedAt = 0;
{
  const mint = async (slug) => (await act({ action: 'jump', slug }, cookie)).body?.url;
  const notServed = await act({ action: 'jump', slug: mk1 }, cookie);
  check('G0 jump into a mock-only store (no D1 binding in this build, not in the registry) is refused', /not active in this registry|does not serve that store/.test(notServed.body?.error ?? ''), notServed.body?.error ?? '');

  const redirect = await ppost('/platform', { action: 'jump', slug: 'alpha' }, cookie);
  check('G1 the Jump button answers 303 to alpha\'s own host with a token, and drops the referrer', redirect.status === 303 && /^http:\/\/alpha\.localhost:8787\/admin\/jump\?token=/.test(redirect.headers.location ?? '') && redirect.headers['referrer-policy'] === 'no-referrer', `${redirect.status} ${(redirect.headers.location ?? '').slice(0, 45)}`);
  const redirectUrl = redirect.headers.location;

  // Mint the token whose expiry is tested at the end, so the 60 s wait overlaps the other checks.
  expiryToken = await mint('alpha');
  expiryIssuedAt = Date.now();

  const use = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(redirectUrl))}`, { host: HOST('alpha') });
  const sess = cookieOf(use, 'admin_session');
  const raw = rawCookie(use, 'admin_session');
  check('G2 alpha exchanges the token: 303 to /admin and its OWN admin_session cookie', use.status === 303 && use.headers.location === '/admin' && !!sess, `${use.status} ${use.headers.location}`);
  check('G2b that cookie is host-only (no Domain), HttpOnly, SameSite=Lax', /HttpOnly/i.test(raw) && /SameSite=Lax/i.test(raw) && !/Domain=/i.test(raw));
  check('G2c the jump response is not cached and sends no referrer', /no-store/.test(use.headers['cache-control'] ?? '') && use.headers['referrer-policy'] === 'no-referrer');
  const adminPage = await sget('alpha', '/admin', sess);
  const usersPage = await sget('alpha', '/admin/users', sess);
  const settingsPage = await sget('alpha', '/admin/settings', sess);
  check('G3 the session has role platform: /admin, /admin/users and /admin/settings are 200', adminPage.status === 200 && usersPage.status === 200 && settingsPage.status === 200, `${adminPage.status} ${usersPage.status} ${settingsPage.status}`);

  const betaTry = await sget('beta', '/admin', sess);
  check("G4 alpha's cookie does not work on beta (redirect to sign-in)", betaTry.status === 303 && betaTry.headers.location === '/admin/login', `${betaTry.status}`);
  const gammaTry = await sget('gamma', '/admin', sess);
  check("G4b alpha's cookie does not work on gamma", gammaTry.status === 303 && gammaTry.headers.location === '/admin/login', `${gammaTry.status}`);
  const onPlatform = await pget('/platform', sess.replace('admin_session=', 'platform_session='));
  check("G4c alpha's session value presented as a platform cookie is not accepted", onPlatform.status === 303 && onPlatform.headers.location === '/platform/login', `${onPlatform.status}`);
  const noPlatformCookieOnStore = await sget('alpha', '/admin', cookie);
  check("G4d the platform cookie sent to alpha is ignored (different cookie name, different key)", noPlatformCookieOnStore.status === 303, `${noPlatformCookieOnStore.status}`);

  const reuse = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(redirectUrl))}`, { host: HOST('alpha') });
  check('G5 the same token cannot be used twice (403, no cookie)', reuse.status === 403 && !cookieOf(reuse, 'admin_session'), `${reuse.status}`);

  const forAlpha = await mint('alpha');
  const onBeta = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(forAlpha))}`, { host: HOST('beta') });
  check("G6 a token minted for alpha is rejected by beta (slug-bound)", onBeta.status === 403 && !cookieOf(onBeta, 'admin_session'), `${onBeta.status}`);
  const stillGood = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(forAlpha))}`, { host: HOST('alpha') });
  check("G6b ...and was not spent by that attempt: alpha still accepts it", stillGood.status === 303 && !!cookieOf(stillGood, 'admin_session'), `${stillGood.status}`);
  const forBeta = await mint('beta');
  const onAlpha = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(forBeta))}`, { host: HOST('alpha') });
  check("G6c a token minted for beta is rejected by alpha", onAlpha.status === 403 && !cookieOf(onAlpha, 'admin_session'), `${onAlpha.status}`);

  const asLogin = await spost('alpha', '/admin/verify', { token: tokenOf(await mint('alpha')) });
  check('G7 a jump token is not a sign-in link: /admin/verify rejects it', /invalid, expired, or already used/.test(asLogin.body) && !cookieOf(asLogin, 'admin_session'));

  const forgedExpired = signJumpToken({ slug: 'alpha', ttlSeconds: -5 });
  const fe = await req(base, `/admin/jump?token=${encodeURIComponent(forgedExpired)}`, { host: HOST('alpha') });
  check('G8 a correctly signed but already-expired token is rejected', fe.status === 403, `${fe.status}`);
  const forgedUnknown = signJumpToken({ slug: 'alpha', ttlSeconds: 60 });
  const fu = await req(base, `/admin/jump?token=${encodeURIComponent(forgedUnknown)}`, { host: HOST('alpha') });
  check('G9 a correctly signed token with no row in alpha\'s database is rejected (needs the dashboard to issue it)', fu.status === 403, `${fu.status}`);
  const junk = await req(base, '/admin/jump?token=not-a-token', { host: HOST('alpha') });
  const none = await req(base, '/admin/jump', { host: HOST('alpha') });
  check('G10 junk or missing token: 403', junk.status === 403 && none.status === 403, `${junk.status}/${none.status}`);

  const row = d1Row(binding('alpha'), "SELECT COUNT(*) AS n, MAX(actor_email) AS who, MAX(actor_role) AS role FROM admin_audit WHERE action = 'store_jump'");
  check('G11 every successful jump is in alpha\'s admin_audit (store_jump, operator email, role platform)', Number(row?.n) >= 2 && row.who === OPERATOR && row.role === 'platform', JSON.stringify(row));
  const activity = (await dash(cookie)).audit;
  check('G12 each issued token is in the platform activity list (jump_issued)', activity.filter((a) => a.action === 'jump_issued').length >= 5, `${activity.filter((a) => a.action === 'jump_issued').length} entries`);
  const noPlatformKeyLeak = !JSON.stringify(await dash(cookie)).includes('token=');
  check('G13 the dashboard data never contains a token (invite and jump tokens are shown once, not stored)', noPlatformKeyLeak);
}

// ── H. who gets in ──────────────────────────────────────────────────────────────────────────────────────────────────
{
  for (const role of ['owner', 'staff']) {
    const forged = `platform_session=${signPlatformCookie({ role })}`;
    const page = await pget('/platform', forged);
    const post = await ppost('/platform', newStoreFields(`h${role}${suffix}`), forged, JSON_ACCEPT);
    const after = await dash(cookie);
    check(`H1 a validly signed "${role}" session gets 403 on the dashboard page`, page.status === 403 && /can't open the platform dashboard/.test(page.body), `${page.status}`);
    check(`H1b ...and 403 on a create POST, which creates nothing`, post.status === 403 && !after.stores.some((s) => s.slug === `h${role}${suffix}`), `${post.status}`);
  }
  const wrongKey = await pget('/platform', `platform_session=${signPlatformCookie({ secret: 'not-the-secret' })}`);
  check('H2 a session signed with the wrong key redirects to sign-in', wrongKey.status === 303 && wrongKey.headers.location === '/platform/login', `${wrongKey.status}`);
  const expired = await pget('/platform', `platform_session=${signPlatformCookie({ ttlSeconds: -10 })}`);
  check('H3 an expired platform session redirects to sign-in', expired.status === 303, `${expired.status}`);
  const stranger = await pget('/platform', `platform_session=${signPlatformCookie({ email: 'someone.else@tulid.test' })}`);
  check('H4 a correctly signed session for an address that is not in PLATFORM_ADMINS redirects to sign-in', stranger.status === 303, `${stranger.status}`);
  if (alphaOwner) {
    const asAdmin = await pget('/platform', alphaOwner);
    const asPlatform = await pget('/platform', alphaOwner.replace('admin_session=', 'platform_session='));
    check("H5 a real alpha owner's session cookie (either name) does not open the dashboard", asAdmin.status === 303 && asPlatform.status === 303, `${asAdmin.status}/${asPlatform.status}`);
    const apiTry = await ppost('/platform', newStoreFields(`h5${suffix}`), alphaOwner.replace('admin_session=', 'platform_session='), JSON_ACCEPT);
    check("H5b ...and cannot create a store with it", apiTry.status === 303 && !(await dash(cookie)).stores.some((s) => s.slug === `h5${suffix}`));
  }

  // Expiry of a real jump token: 60 seconds.
  const waitMs = 62_000 - (Date.now() - expiryIssuedAt);
  if (waitMs > 0) {
    console.log(`(waiting ${Math.ceil(waitMs / 1000)} s for the jump token to pass its 60 s lifetime)`);
    await sleep(waitMs);
  }
  const late = await req(base, `/admin/jump?token=${encodeURIComponent(tokenOf(expiryToken))}`, { host: HOST('alpha') });
  check('G14 an unused jump token is rejected after 60 seconds', late.status === 403 && !cookieOf(late, 'admin_session'), `${late.status}, ${Math.round((Date.now() - expiryIssuedAt) / 1000)} s after issue`);

  // Sign out everywhere ends every operator session; a new link gives a new one.
  const out = await ppost('/platform/logout', { everywhere: '1' }, cookie);
  check('H6 sign out everywhere: 303 to sign-in and the cookie is cleared', out.status === 303 && out.headers.location === '/platform/login');
  const dead = await pget('/platform', cookie);
  check('H6b the old session no longer works anywhere (credential version moved on)', dead.status === 303 && dead.headers.location === '/platform/login', `${dead.status}`);
  await ppost('/api/dev-platform', { action: 'reset' }); // clears the sign-in cooldown
  await ppost('/platform/login', { email: OPERATOR });
  const fresh = (await devLinks(`email=${OPERATOR}&kind=login`)).at(-1);
  const verified = await ppost('/platform/verify', { token: tokenOf(fresh.url) });
  const newCookie = cookieOf(verified, 'platform_session');
  const back = newCookie ? await pget('/platform', newCookie) : null;
  check('H7 signing in again after that works', verified.status === 303 && back?.status === 200, `${verified.status} ${back?.status}`);
}

const failed = checks.filter((c) => !c.ok);
mkdirSync(join(root, '.spike'), { recursive: true });
writeFileSync(join(root, '.spike', 'platform-check.json'), JSON.stringify({ base, ranAt: new Date().toISOString(), checks, passed: failed.length === 0 }, null, 2) + '\n');
console.log(`\n${checks.length} checks, ${checks.filter((c) => c.ok).length} passed`);
console.log(failed.length === 0 ? 'PLATFORM CHECK: PASS' : `PLATFORM CHECK: FAIL (${failed.length} failing)`);
process.exit(failed.length === 0 ? 0 : 1);
