import { describe, expect, it } from 'vitest';
import { capabilityFor, can } from '../../features/auth/roles';

/**
 * Admin → Emails: the page, its API route, the nav entry and the role gate. The route imports tenantDb() and the audit trail
 * (runtime bindings), which a unit test cannot load, so what it must guarantee is pinned from its source: everything is read
 * and checked before anything is written, the email is named by a fixed list, every answer is a redirect, and every path is
 * built by the addressing helpers.
 */

const sources = import.meta.glob(
  ['/src/pages/app/emails.astro', '/src/pages/app/api/emails.ts', '/src/layouts/AdminLayout.astro', '/src/features/email/EmailWordingForm.astro'],
  { eager: true, query: '?raw', import: 'default' },
) as Record<string, string>;

const route = sources['/src/pages/app/api/emails.ts'];
const page = sources['/src/pages/app/emails.astro'];
const layout = sources['/src/layouts/AdminLayout.astro'];
const form = sources['/src/features/email/EmailWordingForm.astro'];

describe('the Emails API route', () => {
  it('names the email from a fixed list, never from the request', () => {
    expect(route).toMatch(/if \(!isEmailKind\(kind\)\) return redirect\(page, 303\)/);
    expect(route).toMatch(/if \(!isWordingField\(reset\)\) return back\(\)/);
  });

  it('checks everything before it writes anything', () => {
    const parse = route.indexOf('parseWording(typed)');
    const save = route.indexOf('await saveEmailWording(');
    const refuse = route.indexOf('if (!parsed.ok)');
    expect(parse).toBeGreaterThan(-1);
    expect(parse).toBeLessThan(refuse);
    expect(refuse).toBeLessThan(save);
    // A refusal keeps what was typed, with its errors, for the page to show.
    expect(route).toMatch(/stashEmailDraft\(cookies, \{ kind, values: parsed\.values, errors: parsed\.errors \}\)/);
  });

  it('is scoped to this store by tenantDb(), and records that wording changed, not what it said', () => {
    expect(route).toMatch(/const db = tenantDb\(\)/);
    expect(route).toMatch(/saveEmailWording\(db, kind, parsed\.value\)/);
    expect(route).toMatch(/resetEmailWording\(db, kind, reset\)/);
    expect(route).toMatch(/audit\(locals\.admin, 'settings_changed', 'email_wording', \{ email: kind \}, request\)/);
    expect(route).not.toMatch(/audit\([^)]*parsed\.value/);
  });

  it('always answers with a redirect back to the page, and builds its path with adminPath()', () => {
    expect(route).toMatch(/const page = adminPath\('\/emails'\)/);
    expect(route.match(/return (?:redirect|back)\(/g)!.length).toBeGreaterThanOrEqual(4);
    expect(route).not.toMatch(/new Response\(/);
  });

  it('resets one part and keeps the others as typed', () => {
    expect(route).toMatch(/\[reset\]: ''/);
    expect(route).toMatch(/stashEmailDraft\(cookies, \{ kind, values, errors: \{\} \}\)/);
  });
});

describe('the Emails page', () => {
  it('lists every email, and posts to the API route through the addressing helpers', () => {
    expect(page).toMatch(/EMAIL_KINDS\.map\(/);
    expect(page).toMatch(/action=\{adminApiPath\('\/emails'\)\}/);
    expect(page).toMatch(/active="emails"/);
    expect(page).toMatch(/takeEmailDraft\(Astro\.cookies\)/);
  });

  it('reads the store\'s own wording through tenantDb()', () => {
    expect(page).toMatch(/listEmailWording\(tenant\)/);
    expect(page).toMatch(/const tenant = tenantDb\(\)/);
  });

  it('has a reset button, a live preview and the tags for every part', () => {
    expect(form).toMatch(/name="_reset"/);
    expect(form).toMatch(/data-preview=/);
    expect(form).toMatch(/spec\.tags\.map\(/);
    expect(form).toMatch(/data-tag=/);
  });

  it('is in the admin menu, between Footer and Media', () => {
    expect(layout).toMatch(/\| 'emails'/);
    expect(layout).toMatch(/\{ key: 'emails', label: 'Emails', href: adminPath\('\/emails'\) \}/);
    expect(layout.indexOf("key: 'footer'")).toBeLessThan(layout.indexOf("key: 'emails'"));
    expect(layout.indexOf("key: 'emails'")).toBeLessThan(layout.indexOf("key: 'media'"));
  });
});

describe('who may open it', () => {
  it('the page and its route are store settings: owners only, never staff', () => {
    for (const path of ['/app/emails', '/app/api/emails']) {
      expect(capabilityFor(path), path).toBe('settings');
      expect(can('owner', capabilityFor(path)), path).toBe(true);
      expect(can('staff', capabilityFor(path)), path).toBe(false);
    }
  });
});
