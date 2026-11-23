import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { ADMIN_STORES_SQL, storesForAdminEmail } from '../tenant/adminDirectory';
import { platformRobotsTxt } from '../tenant/storeUrl';
import { rateLimitBucket, rateLimitedResponse } from './rateLimit';
import {
  platformSignInForm,
  platformSignInReply,
  requestSignInLinks,
  type SignInDeps,
} from './signin';
import { SIGNIN_COPY, confirmBody, invalidLinkBody, neutralDocument, sentBody, signInFormBody } from './signinPages';

/**
 * Task 4: generic sign-in. There is no password in this app (sign-in is an emailed single-use link), so the "dummy
 * password hash" of the brief is `pad()`: the cost of issuing a link, spent when there is no account to issue one for.
 */

interface Store {
  slug: string;
  name: string;
  host: string;
}
const MUGS: Store = { slug: 'mugs', name: 'Mugs & Co', host: 'shop.mugs-and-co.example' };
const ROVER: Store = { slug: 'rover', name: 'Rover Outfitters', host: 'rover.example.net' };

/** A sign-in world: which store each address administers, and a log of everything the flow did. */
function world(accounts: Record<string, Store[]>) {
  const log: string[] = [];
  const deliveries: Array<{ store: string; email: string; token: string }> = [];
  const cooling = new Set<string>();
  const deferred: Promise<unknown>[] = [];
  const deps: SignInDeps<Store> = {
    findAccounts: async (email) => {
      log.push(`find:${email}`);
      return accounts[email] ?? [];
    },
    recentLink: async (store, email) => {
      log.push(`recent:${store.slug}`);
      return cooling.has(`${store.slug}:${email}`);
    },
    issue: async (store, email) => {
      log.push(`issue:${store.slug}`);
      return { token: `token-for-${store.slug}-${email}` };
    },
    deliver: async (store, email, token) => {
      log.push(`deliver:${store.slug}`);
      deliveries.push({ store: store.slug, email, token });
    },
    pad: async () => {
      log.push('pad');
    },
    defer: (work) => {
      deferred.push(work);
    },
  };
  return { deps, log, deliveries, cooling, settle: () => Promise.all(deferred) };
}

describe('requestSignInLinks', () => {
  it('an unknown address gets the same outcome as a known one, and runs the padding work in place of issuing', async () => {
    const w = world({ 'owner@mugs.example': [MUGS] });
    expect(await requestSignInLinks('owner@mugs.example', w.deps)).toBe('sent');
    await w.settle();
    expect(w.log).toEqual(['find:owner@mugs.example', 'recent:mugs', 'issue:mugs', 'deliver:mugs']);

    const stranger = world({ 'owner@mugs.example': [MUGS] });
    expect(await requestSignInLinks('nobody@nowhere.example', stranger.deps)).toBe('sent');
    await stranger.settle();
    // The dummy cost ran; nothing was issued or sent.
    expect(stranger.log).toEqual(['find:nobody@nowhere.example', 'pad']);
    expect(stranger.deliveries).toEqual([]);
  });

  it('pads, rather than skipping work, for an address still in its one-a-minute cooldown', async () => {
    const w = world({ 'owner@mugs.example': [MUGS] });
    w.cooling.add('mugs:owner@mugs.example');
    expect(await requestSignInLinks('owner@mugs.example', w.deps)).toBe('sent');
    expect(w.log).toEqual(['find:owner@mugs.example', 'recent:mugs', 'pad']);
    expect(w.deliveries).toEqual([]);
  });

  it('sends the email after the response: issuing is awaited, delivery is deferred', async () => {
    const w = world({ 'owner@mugs.example': [MUGS] });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    w.deps.deliver = async (store, email, token) => {
      await gate; // a slow provider
      w.deliveries.push({ store: store.slug, email, token });
    };
    expect(await requestSignInLinks('owner@mugs.example', w.deps)).toBe('sent'); // returned while delivery is still waiting
    expect(w.deliveries).toEqual([]);
    release();
    await w.settle();
    expect(w.deliveries).toHaveLength(1);
  });

  it('a delivery failure is logged and never reaches the visitor', async () => {
    const w = world({ 'owner@mugs.example': [MUGS] });
    w.deps.deliver = async () => {
      throw new Error('provider down');
    };
    const quiet = console.error;
    console.error = () => undefined;
    try {
      expect(await requestSignInLinks('owner@mugs.example', w.deps)).toBe('sent');
      await expect(w.settle()).resolves.toBeDefined();
    } finally {
      console.error = quiet;
    }
  });

  it('a single-store address gets exactly one link, for that store', async () => {
    const w = world({ 'solo@x.example': [ROVER] });
    await requestSignInLinks('Solo@X.example ', w.deps); // case and spaces do not matter
    await w.settle();
    expect(w.deliveries).toEqual([{ store: 'rover', email: 'solo@x.example', token: 'token-for-rover-solo@x.example' }]);
  });

  it('a multi-store address gets one link per store it administers, and nothing for any other store', async () => {
    const w = world({ 'both@x.example': [MUGS, ROVER], 'other@x.example': [{ slug: 'secret', name: 'Secret Shop', host: 'secret.example' }] });
    await requestSignInLinks('both@x.example', w.deps);
    await w.settle();
    expect(w.deliveries.map((d) => d.store)).toEqual(['mugs', 'rover']);
    expect(w.deliveries.every((d) => d.email === 'both@x.example')).toBe(true);
    expect(w.log.join(' ')).not.toContain('secret');
  });

  it('an address that is not an address is refused from its text alone, before any lookup', async () => {
    const w = world({});
    for (const bad of ['', 'plain', 'a@b', 'two words@x.example', `${'a'.repeat(250)}@x.example`]) {
      expect(await requestSignInLinks(bad, w.deps), bad).toBe('bad-email');
    }
    expect(w.log).toEqual([]);
  });
});

describe('the platform host sign-in reply', () => {
  const ACTION = '/app/login';

  it('has one status and one body for an unknown address, a one-store admin and a multi-store admin', async () => {
    const replies = await Promise.all(
      [
        ['nobody@nowhere.example', world({})],
        ['solo@x.example', world({ 'solo@x.example': [ROVER] })],
        ['both@x.example', world({ 'both@x.example': [MUGS, ROVER] })],
      ].map(async ([email, w]) => platformSignInReply(email as string, (w as ReturnType<typeof world>).deps, ACTION)),
    );
    for (const reply of replies) {
      expect(reply.status).toBe(200);
      expect(reply.html).toBe(replies[0].html);
      expect(reply.headers).toEqual(replies[0].headers);
    }
    expect(replies[0].html).toContain(SIGNIN_COPY.sent);
    expect(replies[0].html).toContain(SIGNIN_COPY.codeLife);
  });

  it('never contains a store name, slug or hostname, for any address', async () => {
    const stores = [MUGS, ROVER, { slug: 'secret', name: 'Secret Shop', host: 'secret.example' }];
    const w = world({ 'both@x.example': [MUGS, ROVER] });
    const pages = [
      (await platformSignInReply('both@x.example', w.deps, ACTION)).html,
      (await platformSignInReply('nobody@nowhere.example', world({}).deps, ACTION)).html,
      (await platformSignInReply('not an address', w.deps, ACTION)).html,
      platformSignInForm(ACTION).html,
      neutralDocument('Sign in', invalidLinkBody('Sign in', ACTION)),
    ];
    for (const html of pages) {
      for (const store of stores) {
        expect(html).not.toContain(store.slug);
        expect(html).not.toContain(store.name);
        expect(html).not.toContain(store.host);
      }
    }
  });

  it('a malformed address gets the same answer whoever it is, and the form is the same for every visitor', async () => {
    const a = await platformSignInReply('nope', world({}).deps, ACTION);
    const b = await platformSignInReply('also nope', world({ 'x@y.example': [MUGS] }).deps, ACTION);
    expect(a).toEqual(b);
    expect(a.html).toContain(SIGNIN_COPY.badEmail);
    expect(platformSignInForm(ACTION).html).not.toContain('name="store"');
    expect(platformSignInForm(ACTION).html).toContain('name="email"');
  });

  it('the sign-in form posts to the generic path and does not ask which store', () => {
    const html = signInFormBody({ action: ACTION, heading: 'Sign in', label: 'Email' });
    expect(html).toContain('action="/app/login"');
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    expect(html).not.toContain('name="store"');
  });
});

describe('the sign-in pages escape what they are given', () => {
  it('a hostile token, summary or action cannot break out of its attribute or text', () => {
    const html = confirmBody({
      heading: '<h1>x</h1>',
      action: '/app/verify"><script>alert(1)</script>',
      token: '"><img src=x onerror=alert(2)>',
      summary: 'Continue as <b>a@b.co</b>',
      button: 'Go',
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
    expect(html).toContain('&lt;script&gt;');
    expect(sentBody('Sign in')).toContain('If that account exists');
  });

  it('every way a link can fail shows one message', () => {
    expect(SIGNIN_COPY.invalidLink).toBe('This link is invalid, expired, or already used. Request a new one.');
    const verifyPage = readFileSync(new URL('../../pages/app/verify.astro', import.meta.url), 'utf8');
    expect(verifyPage).not.toContain('cannot sign in');
    const opVerify = readFileSync(new URL('../../pages/op/verify.astro', import.meta.url), 'utf8');
    expect(opVerify).toContain('operatorInvalidScreen');
    expect(opVerify).not.toContain('startOperatorSession');
    expect(opVerify).not.toContain('consumeLink');
  });
});

describe('the cross-store directory: which stores does an email administer?', () => {
  let pool: Awaited<ReturnType<typeof openPoolDb>>;
  beforeAll(async () => {
    pool = await openPoolDb();
    for (const [id, status] of [['mugs', 'active'], ['rover', 'active'], ['dormant', 'suspended'], ['solo', 'active']] as const) {
      await pool.d1
        .prepare('INSERT INTO tenants (id, name, status, canonical_origin) VALUES (?, ?, ?, ?)')
        .bind(id, `${id} name`, status, `https://${id}.example`)
        .run();
    }
    const admin = (tenant: string, email: string, status = 'active') =>
      pool.d1.prepare("INSERT INTO admin_users (tenant_id, email, role, status) VALUES (?, ?, 'owner', ?)").bind(tenant, email, status).run();
    await admin('mugs', 'both@x.example');
    await admin('rover', 'Both@X.example'.toLowerCase());
    await admin('solo', 'solo@x.example');
    await admin('mugs', 'staff@x.example');
    await admin('mugs', 'gone@x.example', 'disabled');
    await admin('dormant', 'sleepy@x.example');
  });
  afterAll(async () => {
    await pool?.dispose();
  });

  it('a single-store address finds that store', async () => {
    expect(await storesForAdminEmail(pool.d1, 'solo@x.example')).toEqual(['solo']);
  });

  it('a multi-store address finds exactly its own stores, and another address\'s stores are not in the answer', async () => {
    expect(await storesForAdminEmail(pool.d1, 'both@x.example')).toEqual(['mugs', 'rover']);
    expect(await storesForAdminEmail(pool.d1, 'BOTH@x.example ')).toEqual(['mugs', 'rover']);
    expect(await storesForAdminEmail(pool.d1, 'staff@x.example')).toEqual(['mugs']);
  });

  it('finds nothing for an unknown address, a disabled admin, or a suspended store', async () => {
    expect(await storesForAdminEmail(pool.d1, 'nobody@x.example')).toEqual([]);
    expect(await storesForAdminEmail(pool.d1, 'gone@x.example')).toEqual([]);
    expect(await storesForAdminEmail(pool.d1, 'sleepy@x.example')).toEqual([]);
  });

  it('is one statement that takes an email and returns store ids only', () => {
    expect(ADMIN_STORES_SQL).toMatch(/SELECT a\.tenant_id AS id/);
    expect(ADMIN_STORES_SQL).not.toMatch(/\bname\b|\bslug\b|hostname/i);
    expect(ADMIN_STORES_SQL).toContain('LIMIT');
  });
});

describe('an anonymous visitor cannot list stores anywhere on the sign-in surface', () => {
  it('the platform robots.txt names no store', () => {
    const txt = platformRobotsTxt('https://platform.example');
    expect(txt).not.toMatch(/sitemap/i);
    expect(txt).not.toMatch(/\/s\/[a-z0-9-]+/);
  });

  it('the middleware has no store picker left, and the retired page text is gone', () => {
    const middleware = readFileSync(new URL('../../middleware.ts', import.meta.url), 'utf8');
    expect(middleware).not.toContain('chooseStorePage');
    expect(middleware).not.toContain('choose-store');
    expect(middleware).not.toContain('name="store"');
    expect(middleware).not.toContain('Sign in to your store');
    expect(middleware).not.toContain('listTenants');
  });

  it('no sign-in page asks for, or echoes, a store address', () => {
    for (const file of ['../../pages/app/login.astro', '../../pages/app/verify.astro', '../../pages/op/login.astro', '../../pages/op/verify.astro']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source, file).not.toContain('name="store"');
      expect(source, file).not.toContain('storeName');
      expect(source, file).not.toContain('legacyReset');
    }
  });

  it('the sign-in rate limiter covers the sign-in forms and its answer names nothing', async () => {
    expect(rateLimitBucket('POST', '/app/login')).toBe('auth');
    expect(rateLimitBucket('POST', '/op/login')).toBe('auth');
    const res = rateLimitedResponse('/app/login');
    expect(res.status).toBe(429);
    const body = await res.text();
    expect(body).toBe(SIGNIN_COPY.tooManyRequests);
    expect(body).not.toMatch(/store|account|address|exist/i);
    // (`no-store` is the cache directive, not a store name.)
    expect([...res.headers.values()].join(' ')).not.toMatch(/mugs|rover|slug|hostname/i);
  });
});

describe('sign-in pages that exist for a visitor with no session', () => {
  it('the neutral document is indexable by no one and carries no storefront chrome', () => {
    const html = neutralDocument('Sign in', signInFormBody({ action: '/app/login', heading: 'Sign in', label: 'Email' }));
    expect(html).toContain('noindex');
    expect(html).not.toMatch(/<nav|<header|<footer/);
  });
});
