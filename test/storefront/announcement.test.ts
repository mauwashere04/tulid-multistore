import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import Essentials from '../../src/themes/essentials/Header.astro';
import EssentialsFork from '../../src/themes/essentials-fork/Header.astro';
import DefaultTheme from '../../src/themes/default/Header.astro';
import Market from '../../src/themes/market/Header.astro';
import Studio from '../../src/themes/studio/Header.astro';
import StoreAnnouncement from '../../src/features/storefront/controls/StoreAnnouncement.astro';
import { DISMISS_SCRIPT } from '../../src/features/storefront/controls/announcementScript';
import { buildShellModel, type ShellInput } from '../../src/features/storefront/shell';
import type { StorefrontAnnouncement } from '../../src/features/storefront/models';

const bar = (o: Partial<StorefrontAnnouncement> = {}): StorefrontAnnouncement => ({
  text: 'Free shipping over $50',
  href: null,
  linkLabel: null,
  external: false,
  bgColor: null,
  textColor: null,
  dismissible: false,
  version: 'v1',
  endsAt: null,
  ...o,
});

const shell = (announcement: StorefrontAnnouncement | null): ShellInput => ({
  storeName: 'My Shop',
  logoImageKey: null,
  imageBaseUrl: '',
  announcement,
  headerItems: [],
  footerItems: [],
  searchQuery: '',
  cartEnabled: true,
  accountsEnabled: false,
});

const render = async (component: unknown, props: Record<string, unknown>) =>
  (await AstroContainer.create()).renderToString(component as never, { props });

const themes = { essentials: Essentials, 'essentials-fork': EssentialsFork, default: DefaultTheme, market: Market, studio: Studio };

describe.each(Object.entries(themes))('%s header announcement', (_id, Header) => {
  it('shows the bar when there is one and nothing when there is not', async () => {
    const on = await render(Header, { model: buildShellModel(shell(bar())) });
    const off = await render(Header, { model: buildShellModel(shell(null)) });
    expect(on).toContain('data-announcement');
    expect(on).toContain('Free shipping over $50');
    expect(off).not.toContain('data-announcement');
    expect(off).not.toContain('localStorage');
  });

  it('renders the dismiss button only when dismissible', async () => {
    const plain = await render(Header, { model: buildShellModel(shell(bar())) });
    const closable = await render(Header, { model: buildShellModel(shell(bar({ dismissible: true }))) });
    expect(plain).not.toContain('Close announcement');
    expect(closable).toContain('aria-label="Close announcement"');
  });

  it('applies the owner colours as inline style', async () => {
    const html = await render(Header, { model: buildShellModel(shell(bar({ bgColor: '#112233', textColor: '#fefefe' }))) });
    expect(html).toMatch(/style="[^"]*background-color:\s*#112233/);
    expect(html).toMatch(/style="[^"]*color:\s*#fefefe/);
  });
});

describe('StoreAnnouncement markup', () => {
  const html = (o: Partial<StorefrontAnnouncement> = {}) => render(StoreAnnouncement, { announcement: bar(o) });

  it('is in the server HTML, visible, with its height reserved (no layout shift)', async () => {
    const out = await html();
    expect(out).toMatch(/min-h-(9|11)/);
    // Visible by default: the client only ever hides it, it never inserts it.
    expect(out).not.toMatch(/\shidden[\s>=]/);
    expect(out).not.toContain('display:none');
  });

  it('reserves a 44px row for the close button', async () => {
    const out = await html({ dismissible: true });
    expect(out).toContain('min-h-11');
    expect(out).toMatch(/<button[^>]*data-announcement-close[^>]*class="[^"]*h-11[^"]*w-11/);
  });

  it('adds no inline style when the owner kept the theme colours', async () => {
    expect(await html()).not.toMatch(/data-announcement[^>]*style=/);
  });

  it('opens an internal link in the same tab', async () => {
    const out = await html({ href: '/s/acme/sale' });
    expect(out).toContain('href="/s/acme/sale"');
    expect(out).not.toContain('target=');
  });

  it('opens an external link in a new tab with rel noopener', async () => {
    const out = await html({ href: 'https://other.example.org/x', external: true });
    expect(out).toContain('href="https://other.example.org/x"');
    expect(out).toContain('target="_blank"');
    expect(out).toMatch(/rel="[^"]*noopener/);
  });

  it('links the whole message when there is no label, and only the label when there is one', async () => {
    const whole = await html({ href: '/sale' });
    expect(whole).toMatch(/<a [^>]*>\s*Free shipping over \$50\s*<\/a>/);
    const labelled = await html({ href: '/sale', linkLabel: 'Shop now' });
    expect(labelled).toMatch(/<a [^>]*>\s*Shop now\s*<\/a>/);
    expect(labelled).toMatch(/Free shipping over \$50\s*<a /);
  });

  it('escapes the message', async () => {
    const out = await html({ text: '<img src=x onerror=alert(1)>' });
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img');
  });

  it('carries the version and end time the script needs', async () => {
    const out = await html({ version: 'abc123', endsAt: '2026-12-05T23:30:00.000Z' });
    expect(out).toContain('data-version="abc123"');
    expect(out).toContain('data-ends-at="2026-12-05T23:30:00.000Z"');
  });
});

// The inline script, run against a stub DOM: it is the only part of this feature that executes in the browser.
function runScript(opts: {
  version?: string;
  endsAt?: string | null;
  store?: Record<string, string>;
  storeBase?: string;
  now?: number;
  withButton?: boolean;
}) {
  const storage = new Map<string, string>(Object.entries(opts.store ?? {}));
  const barStyle = { display: '' };
  let click: (() => void) | undefined;
  const barEl = {
    style: barStyle,
    getAttribute: (name: string) =>
      name === 'data-version' ? (opts.version ?? 'v1') : name === 'data-ends-at' ? (opts.endsAt ?? null) : null,
    querySelector: () =>
      opts.withButton === false ? null : { addEventListener: (_e: string, fn: () => void) => (click = fn) },
  };
  const localStorage = {
    get length() {
      return storage.size;
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  };
  const document = {
    querySelector: () => barEl,
    documentElement: { getAttribute: () => opts.storeBase ?? '' },
  };
  const RealDate = Date;
  const FakeDate = { now: () => opts.now ?? RealDate.parse('2026-12-02T00:00:00Z'), parse: RealDate.parse };
  new Function('document', 'localStorage', 'Date', DISMISS_SCRIPT)(document, localStorage, FakeDate);
  return { storage, hidden: () => barStyle.display === 'none', click: () => click?.() };
}

describe('dismiss script', () => {
  it('leaves the bar alone for a new visitor', () => {
    expect(runScript({}).hidden()).toBe(false);
  });

  it('hides on click and remembers it per store and version', () => {
    const r = runScript({ version: 'v1', storeBase: '/s/acme' });
    r.click();
    expect(r.hidden()).toBe(true);
    expect([...r.storage.keys()]).toEqual(['minshop_announcement_dismissed/s/acme:v1']);
  });

  it('stays hidden on the next page for the same version', () => {
    expect(runScript({ version: 'v1', store: { 'minshop_announcement_dismissed:v1': '1' } }).hidden()).toBe(true);
  });

  it('shows again when the message was edited (new version), and forgets the old dismissal', () => {
    const r = runScript({ version: 'v2', store: { 'minshop_announcement_dismissed:v1': '1' } });
    expect(r.hidden()).toBe(false);
    expect(r.storage.has('minshop_announcement_dismissed:v1')).toBe(false);
  });

  it("does not read or clear another store's dismissal on a shared origin", () => {
    const other = { 'minshop_announcement_dismissed/s/other:v1': '1' };
    const r = runScript({ version: 'v1', storeBase: '/s/acme', store: other });
    expect(r.hidden()).toBe(false);
    expect(r.storage.get('minshop_announcement_dismissed/s/other:v1')).toBe('1');
  });

  it('hides an expired bar that a cached page still carries', () => {
    const endsAt = '2026-12-01T00:00:00.000Z';
    expect(runScript({ endsAt, now: Date.parse('2026-12-01T00:00:00Z') }).hidden()).toBe(true);
    expect(runScript({ endsAt, now: Date.parse('2026-11-30T23:59:59Z') }).hidden()).toBe(false);
  });

  it('works when storage is blocked', () => {
    const blocked = new Function(
      'document',
      'localStorage',
      'Date',
      DISMISS_SCRIPT,
    );
    let click: (() => void) | undefined;
    const style = { display: '' };
    const el = {
      style,
      getAttribute: () => 'v1',
      querySelector: () => ({ addEventListener: (_e: string, fn: () => void) => (click = fn) }),
    };
    const throwing = new Proxy({}, { get: () => () => { throw new Error('blocked'); } });
    expect(() => blocked({ querySelector: () => el, documentElement: { getAttribute: () => '' } }, throwing, Date)).not.toThrow();
    click?.();
    expect(style.display).toBe('none');
  });
});
