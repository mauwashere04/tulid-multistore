import { chromium, request as playwrightRequest } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { A, AUTH_DIR, B, OPERATOR, PLATFORM_ORIGIN, authFile, signIn, storeUrl } from './support/helpers';

/**
 * Runs once before the suite, after the dev server is up. The database itself was reset and seeded by
 * support/start-server.mjs (it must happen BEFORE the server starts, so the server never has its files pulled from under it).
 *
 * This file:
 *   1. confirms the e2e stores are really being served (a dev server that was already running may have a different database);
 *   2. signs in the three people most specs need, through the real emailed-link flow (the link is read from the dev-only link
 *      viewer, never forged), and saves each browser session. Specs reuse those sessions instead of asking for new links,
 *      because a store sends at most one sign-in link per address per minute.
 */
export default async function globalSetup(): Promise<void> {
  mkdirSync(AUTH_DIR, { recursive: true });
  const api = await playwrightRequest.newContext({ extraHTTPHeaders: {} });

  // 1. the fixtures are there --------------------------------------------------------------------------------------
  for (const [label, store] of [['A', A] as const, ['B', B] as const]) {
    const res = await api.get(storeUrl(store, '/'), { timeout: 180_000 });
    const body = await res.text();
    if (!res.ok() || !body.includes(store.name)) {
      throw new Error(
        `The e2e store ${label} (${store.name}) is not being served at ${storeUrl(store, '/')} (status ${res.status()}).\n` +
          'A dev server that was already running on port 8787 probably has its own database. Stop it and run `npm run e2e` again: ' +
          'the suite then starts its own server and resets the local database to the e2e fixtures.',
      );
    }
  }

  // The operator's sign-in cooldown lives in KV; clear it so a quick re-run against a reused server can still sign in.
  await api.post(`${PLATFORM_ORIGIN}/api/dev-platform`, { form: { action: 'reset' }, headers: { origin: PLATFORM_ORIGIN } });

  // 2. shared sessions ---------------------------------------------------------------------------------------------
  const browser = await chromium.launch();
  try {
    const personas = [
      { name: 'operator' as const, loginUrl: `${PLATFORM_ORIGIN}/op/login`, who: 'operator' as const, email: OPERATOR, landing: /\/op\/?$/ },
      { name: 'owner-a' as const, loginUrl: `${A.origin}/app/login`, who: A, email: A.owner, landing: /\/app\/?$/ },
      // Slug-only store: the confirm button does not work on the platform host (BUG in auth.spec.ts), so spend the link the way
      // the resolver accepts it.
      { name: 'owner-b' as const, loginUrl: `${PLATFORM_ORIGIN}/app/login`, who: B, email: B.owner, landing: /\/app\/?$/, pathModeWorkaround: true },
    ];
    for (const p of personas) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await signIn(page, api, p);
      await context.storageState({ path: authFile(p.name) });
      await context.close();
    }
  } finally {
    await browser.close();
    await api.dispose();
  }
}
