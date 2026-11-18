import { describe, expect, it } from 'vitest';

/**
 * Guard: the admin lives at /app (API: /app/api) and the operator console at /op. The old /admin, /api/admin and
 * /platform prefixes answer with a redirect and nothing else, so no source file may write them as a link, a form
 * action, a fetch path, a redirect target, a cookie path or an email URL. Build such paths with adminPath(),
 * adminApiPath(), operatorPath() or adminUrl() (src/config/addressing.ts, src/features/tenant/storeUrl.ts).
 *
 * This fails the moment someone pastes "/admin/..." into src/ again, which would only keep working because of the
 * redirect (and would break a POST body on a client that does not replay a 308, and lose the `?store=` a path-mode
 * link needs).
 */

// The only places that may name a retired prefix: the redirect code, and the tests that pin what it redirects.
const ALLOWED: Record<string, string> = {
  'src/config/addressing.ts': 'the retired prefixes and the redirect rules (classify)',
  'src/config/addressing.test.ts': 'tests of those redirects',
  'src/features/tenant/addressing.test.ts': 'tests of those redirects on a resolved host',
  'src/features/auth/roles.test.ts': 'the role gate gives a retired path no special treatment',
  // (import.meta.glob never includes the file that calls it, so this file needs no entry.)
};

// A retired prefix at the start of a path: not inside a longer word (`auth/adminSession`), not part of a relative
// import (`../platform/x`) and not a hostname (`http://platform.localhost`).
const OLD_PATH = /(?<![\w.@~/:-])\/(?:api\/admin|admin|platform)(?![\w-])/g;

const sources = import.meta.glob('/src/**/*.{ts,tsx,js,mjs,astro,css,json,md,html,txt}', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

describe('old /admin, /api/admin and /platform paths', () => {
  it('the pattern catches a link and ignores look-alikes', () => {
    const hits = (text: string) => text.match(OLD_PATH) ?? [];
    for (const bad of ['href="/admin/orders"', "fetch('/api/admin/media')", '`${base}/admin/orders/1`', "redirect('/platform', 303)", 'action="/admin"']) {
      expect(hits(bad), bad).not.toHaveLength(0);
    }
    for (const fine of [
      "from '../../features/auth/adminSession'",
      "from '../platform/jump'",
      'http://platform.localhost:8787',
      "'/app/orders'",
      "'/app/api/products'",
      "'/op/login'",
      '/_astro/admin.css',
    ]) {
      expect(hits(fine), fine).toHaveLength(0);
    }
  });

  it('scans the source tree (a broken glob must not pass silently)', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(200);
    for (const file of Object.keys(ALLOWED)) expect(sources[`/${file}`], file).toBeDefined();
  });

  it('appears nowhere in src/ outside the redirect code', () => {
    const found: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.slice(1) in ALLOWED) continue;
      text.split('\n').forEach((line, i) => {
        if (new RegExp(OLD_PATH).test(line)) found.push(`${file.slice(1)}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(found, `Use adminPath() / adminApiPath() / operatorPath() / adminUrl() instead:\n${found.join('\n')}`).toEqual([]);
  });
});
