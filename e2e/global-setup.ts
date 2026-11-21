import { chromium, request as playwrightRequest } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { A, AUTH_DIR, B, OPERATOR, PLATFORM_ORIGIN, authFile, signIn, storeUrl } from './support/helpers';

/**
 * Runs once before the suite, after the dev server is up. The database itself was reset and seeded by
 * support/start-server.mjs (it must happen BEFORE the server starts, so the server never has its files pulled from under it).
 *
 * Writer specs mint their own admin_session cookies. This file only confirms stores A and B are being served, and signs
 * in the operator (platform.spec) through the real emailed-link flow. auth.spec signs itself in, one link per host type.
 */
export default async function globalSetup(): Promise<void> {
  mkdirSync(AUTH_DIR, { recursive: true });
  const api = await playwrightRequest.newContext({ extraHTTPHeaders: {} });

  for (const [label, store] of [['A', A] as const, ['B', B] as const]) {
    const res = await api.get(storeUrl(store, '/'), { timeout: 180_000 });
    const body = await res.text();
    if (!res.ok() || !body.includes(store.name)) {
      throw new Error(
        `The e2e store ${label} (${store.name}) is not being served at ${storeUrl(store, '/')} (status ${res.status()}).\n` +
          'Stop anything already bound to port 8787 and run `npm run e2e` again: the suite starts its own server and resets the local database.',
      );
    }
  }

  // The operator's sign-in cooldown lives in KV; clear it so this run can sign in.
  await api.post(`${PLATFORM_ORIGIN}/api/dev-platform`, { form: { action: 'reset' }, headers: { origin: PLATFORM_ORIGIN } });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, api, {
      loginUrl: `${PLATFORM_ORIGIN}/op/login`,
      who: 'operator',
      email: OPERATOR,
      landing: /\/op\/?$/,
    });
    await context.storageState({ path: authFile('operator') });
    await context.close();
  } finally {
    await browser.close();
    await api.dispose();
  }
}
