import { describe, expect, it } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import StorePopup from '../../src/features/storefront/controls/StorePopup.astro';
import PopupCard from '../../src/features/storefront/controls/PopupCard.astro';
import { POPUP_SCRIPT } from '../../src/features/storefront/controls/popupScript';
import { POPUP_CSS } from '../../src/features/storefront/controls/popupStyles';
import type { StorefrontPopup } from '../../src/features/storefront/models';

/**
 * The popup control, end to end except the network: the markup the server renders, and the script that runs in the
 * shopper's browser, executed against a small stand-in for the DOM that is BUILT FROM THAT MARKUP. So a hook the script
 * needs (a role, a data attribute, a button) that the markup lost makes these tests fail, not just a browser.
 */

const popup = (o: Partial<StorefrontPopup> = {}): StorefrontPopup => ({
  id: 'pop_aaaaaaaaaa',
  hash: 'h1',
  type: 'newsletter',
  layout: 'modal',
  heading: 'Join the list',
  body: 'New arrivals first.',
  image: null,
  button: null,
  newsletter: { submitLabel: 'Subscribe', successMessage: 'Thanks, you are in!', signupUrl: '/s/acme/api/popups/pop_aaaaaaaaaa/signup' },
  bgColor: '#ffffff',
  textColor: '#111827',
  trigger: { type: 'time', value: 3 },
  frequency: { type: 'session', days: 7 },
  startsAt: null,
  endsAt: null,
  ...o,
});

const render = async (component: unknown, props: Record<string, unknown>): Promise<string> =>
  (await AstroContainer.create()).renderToString(component as never, { props });
const renderPopups = (popups: StorefrontPopup[] | null) => render(StorePopup, { popups });

// ── markup ──────────────────────────────────────────────────────────────────────────────────────────────────────

describe('StorePopup markup', () => {
  it('renders nothing at all when there is no popup to show: no markup, no stylesheet, no script', async () => {
    for (const none of [null, []]) {
      const html = await renderPopups(none);
      expect(html.trim()).toBe('');
    }
  });

  it('renders one inert <template> per candidate, in priority order, with ONE stylesheet and ONE script', async () => {
    const html = await renderPopups([popup({ id: 'pop_bbbbbbbbbb', heading: 'First' }), popup({ id: 'pop_cccccccccc', heading: 'Second' })]);
    const ids = [...html.matchAll(/<template[^>]*\sdata-popup="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(['pop_bbbbbbbbbb', 'pop_cccccccccc']);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html.match(/<style/g)).toHaveLength(1);
    expect(html).toContain('data-popup-styles');
    // Nothing is visible until the script opens one: the dialogs live inside the templates.
    const visible = html.replace(/<template[\s\S]*?<\/template>/g, '').replace(/<(style|script)[\s\S]*?<\/\1>/g, '');
    expect(visible).not.toContain('role="dialog"');
    expect(visible).not.toContain('<h2');
  });

  it("carries the rules the browser needs on each template", async () => {
    const html = await renderPopups([
      popup({ hash: 'abc', trigger: { type: 'scroll', value: 40 }, frequency: { type: 'days', days: 3 }, startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-05T00:00:00.000Z' }),
    ]);
    const tag = /<template[^>]*>/.exec(html)![0];
    for (const attr of ['data-hash="abc"', 'data-frequency="days"', 'data-days="3"', 'data-trigger="scroll"', 'data-trigger-value="40"', 'data-starts="2026-12-01T00:00:00.000Z"', 'data-ends="2026-12-05T00:00:00.000Z"']) {
      expect(tag, attr).toContain(attr);
    }
  });

  describe('accessibility', () => {
    it('is a modal dialog named by its heading and described by its text', async () => {
      const html = await render(PopupCard, { popup: popup() });
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      const labelled = /aria-labelledby="([^"]+)"/.exec(html)![1];
      const described = /aria-describedby="([^"]+)"/.exec(html)![1];
      expect(html).toMatch(new RegExp(`<h2[^>]*id="${labelled}"[^>]*>Join the list</h2>`));
      expect(html).toMatch(new RegExp(`<p[^>]*id="${described}"`));
      // Focusable by script, not a tab stop of its own.
      expect(html).toMatch(/role="dialog"[^>]*tabindex="-1"|tabindex="-1"[^>]*role="dialog"/);
    });

    it('does not claim a description when there is no text', async () => {
      expect(await render(PopupCard, { popup: popup({ body: '' }) })).not.toContain('aria-describedby');
    });

    it('has a labelled close button that is 44px square', async () => {
      const html = await render(PopupCard, { popup: popup() });
      expect(html).toMatch(/<button[^>]*type="button"[^>]*data-popup-close[^>]*aria-label="Close"|<button[^>]*aria-label="Close"[^>]*data-popup-close/);
      expect(POPUP_CSS).toMatch(/\.sp-close\{[^}]*width:44px;height:44px/);
    });

    it('sizes every control to 44px or more', () => {
      expect(POPUP_CSS).toMatch(/\.sp-btn\{[^}]*min-height:44px/);
      expect(POPUP_CSS).toMatch(/\.sp-input\{[^}]*min-height:44px/);
    });

    it('is fixed-position and never locks the page scroll, so nothing jumps or shifts', () => {
      expect(POPUP_CSS).toMatch(/\.sp-root\{position:fixed/);
      expect(POPUP_CSS).toContain('overscroll-behavior:contain');
      // (scrollTop and scrollHeight are READ to measure the scroll trigger; nothing is ever written to the page.)
      expect(POPUP_SCRIPT).not.toMatch(/\.style\b|overflow|scrollTo\(|scrollBy\(|scrollIntoView|padding-right|paddingRight/);
    });

    it('respects reduced motion', () => {
      expect(POPUP_CSS).toContain('prefers-reduced-motion:no-preference');
    });

    it('lazy-loads its picture and reserves its space', async () => {
      const html = await render(PopupCard, { popup: popup({ image: { src: '/images/media/a.webp', width: 800, height: 600 } }) });
      expect(html).toMatch(/<img[^>]*loading="lazy"/);
      expect(html).toMatch(/<img[^>]*decoding="async"/);
      expect(html).toMatch(/<img[^>]*width="800"[^>]*height="600"|<img[^>]*height="600"[^>]*width="800"/);
      expect(html).toContain('aspect-ratio:800/600');
      expect(html).toMatch(/<img[^>]*alt=""/);
    });

    it('puts the picture inside the inert template, so it is not fetched until the popup opens', async () => {
      const html = await renderPopups([popup({ image: { src: '/images/media/a.webp', width: null, height: null } })]);
      const outside = html.replace(/<template[\s\S]*?<\/template>/g, '');
      expect(outside).not.toContain('<img');
      expect(html).toContain('/images/media/a.webp');
    });
  });

  describe('content', () => {
    it('has a backdrop for the centered modal and none for the bottom-corner slide-in', async () => {
      const modal = await render(PopupCard, { popup: popup({ layout: 'modal' }) });
      const slide = await render(PopupCard, { popup: popup({ layout: 'slide_in' }) });
      expect(modal).toContain('data-popup-backdrop');
      expect(modal).toContain('sp-modal');
      expect(slide).not.toContain('data-popup-backdrop');
      expect(slide).toContain('sp-slide');
    });

    it("applies the owner's colours as custom properties", async () => {
      const html = await render(PopupCard, { popup: popup({ bgColor: '#112233', textColor: '#fefefe' }) });
      expect(html).toContain('--sp-bg:#112233;--sp-fg:#fefefe');
    });

    it('escapes everything the owner typed', async () => {
      const html = await render(PopupCard, { popup: popup({ heading: '<img src=x onerror=alert(1)>', body: '<script>alert(1)</script>' }) });
      expect(html).not.toContain('<img src=x');
      expect(html).not.toContain('<script>alert');
      expect(html).toContain('&lt;img');
    });

    it('a newsletter popup has a labelled email field, a submit button, a hidden honeypot and a success message', async () => {
      const html = await render(PopupCard, { popup: popup() });
      expect(html).toMatch(/<form[^>]*data-popup-form[^>]*data-signup-url="\/s\/acme\/api\/popups\/pop_aaaaaaaaaa\/signup"/);
      expect(html).toMatch(/<label[^>]*for="(sp-[^"]+-email)"[^>]*>Email address<\/label>/);
      expect(html).toMatch(/<input[^>]*type="email"[^>]*name="email"[^>]*required|<input[^>]*name="email"[^>]*type="email"/);
      expect(html).toMatch(/<div class="sp-hp" aria-hidden="true">[\s\S]*name="company_website"[^>]*tabindex="-1"|name="company_website"[^>]*tabindex="-1"/);
      expect(html).toMatch(/<button type="submit"[^>]*>Subscribe<\/button>/);
      expect(html).toMatch(/<p[^>]*data-popup-success[^>]*role="status"[^>]*hidden[^>]*>Thanks, you are in!<\/p>|<p[^>]*role="status"[^>]*data-popup-success/);
    });

    it('a promo popup has a button link, opening other sites in a new tab', async () => {
      const own = await render(PopupCard, { popup: popup({ type: 'promo', newsletter: null, button: { label: 'Shop', href: '/s/acme/sale', external: false } }) });
      expect(own).toMatch(/<a[^>]*class="sp-btn"[^>]*href="\/s\/acme\/sale"[^>]*>Shop<\/a>|<a[^>]*href="\/s\/acme\/sale"[^>]*>\s*Shop\s*<\/a>/);
      expect(own).not.toContain('target=');
      expect(own).not.toContain('data-popup-form');
      const other = await render(PopupCard, { popup: popup({ type: 'promo', newsletter: null, button: { label: 'Go', href: 'https://other.example/x', external: true } }) });
      expect(other).toContain('target="_blank"');
      expect(other).toMatch(/rel="[^"]*noopener/);
    });

    it('an announcement is a message and nothing else', async () => {
      const html = await render(PopupCard, { popup: popup({ type: 'announcement', newsletter: null }) });
      expect(html).not.toContain('data-popup-form');
      expect(html).not.toContain('class="sp-btn"');
      expect(html).toContain('Join the list');
    });
  });

  describe('preview mode (the Admin form)', () => {
    it('draws the same card, inert: no dialog role, no ids, disabled controls, every optional part present', async () => {
      const html = await render(PopupCard, { popup: popup({ body: '' }), preview: true });
      expect(html).not.toContain('role="dialog"');
      expect(html).not.toContain('aria-modal');
      expect(html).not.toMatch(/\sid="sp-/);
      expect(html).toMatch(/<button[^>]*data-popup-close[^>]*disabled|<button[^>]*disabled[^>]*data-popup-close/);
      for (const hook of ['data-pv="dialog"', 'data-pv="image"', 'data-pv="button"', 'data-pv="form"', 'data-pv-text="heading"', 'data-pv-text="body"', 'data-pv-text="submit"']) {
        expect(html, hook).toContain(hook);
      }
      // The empty ones are present but hidden.
      expect(html).toMatch(/data-pv="image"[^>]*hidden|hidden[^>]*data-pv="image"/);
    });
  });
});

describe('where the popup is rendered', () => {
  const sources = import.meta.glob('/src/**/*.astro', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
  const users = Object.entries(sources)
    .filter(([file, text]) => /<StorePopup[\s/>]/.test(text) && !file.includes('/storefront/controls/'))
    .map(([file]) => file);

  it('is rendered once, by the shared Layout every theme goes through, and by no theme', () => {
    expect(users).toEqual(['/src/layouts/Layout.astro']);
    const themes = Object.keys(sources).filter((f) => /^\/src\/themes\/[^/]+\/Header\.astro$/.test(f));
    // Every packaged theme (one with a theme.json) has a Header, so the "no theme renders it" check below covers them all.
    const packaged = Object.keys(import.meta.glob('/src/themes/*/theme.json')).map((f) => f.replace('theme.json', 'Header.astro'));
    expect(packaged.length).toBeGreaterThan(0);
    expect(themes).toEqual(expect.arrayContaining(packaged));
    for (const file of Object.keys(sources).filter((f) => f.startsWith('/src/themes/'))) {
      expect(sources[file], file).not.toMatch(/StorePopup|PopupCard/);
    }
  });

  it('puts it after the footer, outside the store-owned header, and skips the pages popups never use', () => {
    const layout = sources['/src/layouts/Layout.astro'];
    expect(layout.indexOf('<StorePopup')).toBeGreaterThan(layout.indexOf('<StoreFooter'));
    expect(layout).toMatch(/isExcludedPath\(Astro\.url\.pathname\)/);
    expect(layout).toContain('!Astro.locals.themePreview');
    expect(layout).toMatch(/signupUrl:[^\n]*storeUrl\(/);
    expect(layout).toMatch(/resolveHref:[^\n]*storeUrl\(/);
  });
});

// ── the script ──────────────────────────────────────────────────────────────────────────────────────────────────

type Listener = (event: Record<string, unknown>) => void;
/** What the script reads from a keyboard or submit event, plus whether it called preventDefault(). */
interface FakeEvent extends Record<string, unknown> {
  defaultPrevented: boolean;
  preventDefault(): void;
}
const VOID = new Set(['img', 'input', 'br', 'hr', 'meta', 'link']);

/** The few DOM features popupScript uses, over a tree parsed from the rendered markup. */
class Node {
  static doc: Doc;
  tagName: string;
  attrs: Record<string, string>;
  children: Node[] = [];
  parentNode: Node | null = null;
  content: Node | null = null;
  textContent = '';
  value = '';
  hidden: boolean;
  disabled: boolean;
  isContentEditable = false;
  scrollHeight = 0;
  scrollTop = 0;
  style: Record<string, string> = {};
  listeners: Record<string, Listener[]> = {};

  constructor(tag: string, attrs: Record<string, string> = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.hidden = 'hidden' in attrs;
    this.disabled = 'disabled' in attrs;
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  appendChild(child: Node): Node {
    child.parentNode?.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: Node): Node {
    const at = this.children.indexOf(child);
    if (at >= 0) this.children.splice(at, 1);
    child.parentNode = null;
    // A browser drops focus to the body when the focused element leaves the page.
    if (child.contains(Node.doc.activeElement)) Node.doc.activeElement = Node.doc.body;
    return child;
  }
  addEventListener(type: string, fn: Listener): void {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  emit(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners[type] ?? [])]) fn(event);
  }
  click(): void {
    this.emit('click', {});
  }
  contains(other: Node | null): boolean {
    for (let n = other; n; n = n.parentNode) if (n === this) return true;
    return false;
  }
  focus(): void {
    Node.doc.setActive(this);
  }
  descendants(): Node[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }
  matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const m = /^([a-z0-9-]*)((?:\[[^\]]+\])*)$/i.exec(part.trim());
      if (!m) throw new Error(`unsupported selector: ${part}`);
      if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
      for (const a of m[2].matchAll(/\[([a-z-]+)(?:="([^"]*)")?\]/gi)) {
        const have = this.getAttribute(a[1]);
        if (have === null || (a[2] !== undefined && have !== a[2])) return false;
      }
      return true;
    });
  }
  querySelectorAll(selector: string): Node[] {
    return this.descendants().filter((n) => n.matches(selector));
  }
  querySelector(selector: string): Node | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  cloneNode(): Node {
    const copy = new Node(this.tagName.toLowerCase(), this.attrs);
    copy.hidden = this.hidden;
    copy.disabled = this.disabled;
    copy.textContent = this.textContent;
    for (const child of this.children) copy.appendChild(child.cloneNode());
    return copy;
  }
}

class Doc {
  body = new Node('body');
  documentElement: Node;
  activeElement: Node;
  private listeners: Record<string, Listener[]> = {};
  constructor(storeBase: string) {
    this.documentElement = new Node('html', storeBase ? { 'data-store-base': storeBase } : {});
    this.activeElement = this.body;
  }
  querySelectorAll(selector: string): Node[] {
    return this.body.querySelectorAll(selector);
  }
  setActive(el: Node): void {
    this.activeElement = el;
    this.emit('focusin', { target: el });
  }
  addEventListener(type: string, fn: Listener): void {
    (this.listeners[type] ??= []).push(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== fn);
  }
  emit(type: string, event: Record<string, unknown> = {}): void {
    for (const fn of [...(this.listeners[type] ?? [])]) fn(event);
  }
  listenerCount(type: string): number {
    return (this.listeners[type] ?? []).length;
  }
}

const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Rendered HTML (minus <style> and <script>) -> nodes under `into`. A <template>'s children become its `content`. */
function parseInto(html: string, into: Node): void {
  const stack: Node[] = [into];
  const token = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  const slot = (n: Node) => n.content ?? n;
  for (const m of html.matchAll(token)) {
    if (m[5] !== undefined) {
      const text = decode(m[5]).trim();
      if (text) slot(stack[stack.length - 1]).textContent += text;
    } else if (m[2] !== undefined) {
      const tag = m[2].toLowerCase();
      if (m[1] === '/') {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === tag.toUpperCase()) {
            stack.length = i;
            break;
          }
        }
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of (m[3] ?? '').matchAll(/([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
      }
      const el = new Node(tag, attrs);
      if (tag === 'template') el.content = new Node('#fragment');
      slot(stack[stack.length - 1]).appendChild(el);
      if (!VOID.has(tag) && m[4] !== '/') stack.push(el);
    }
  }
}

class Store {
  map = new Map<string, string>();
  private blocked: boolean;
  constructor(init: Record<string, string> = {}, blocked = false) {
    this.blocked = blocked;
    for (const [k, v] of Object.entries(init)) this.map.set(k, v);
  }
  private guard() {
    if (this.blocked) throw new Error('storage is blocked');
  }
  get length() {
    this.guard();
    return this.map.size;
  }
  key(i: number) {
    this.guard();
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    this.guard();
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.guard();
    this.map.set(k, String(v));
  }
  removeItem(k: string) {
    this.guard();
    this.map.delete(k);
  }
}

interface Options {
  /** A mouse that can hover (matchMedia '(hover: hover) and (pointer: fine)'). */
  desktop?: boolean;
  local?: Record<string, string>;
  session?: Record<string, string>;
  storeBase?: string;
  now?: string;
  blocked?: boolean;
  scrollHeight?: number;
  activeInput?: boolean;
  fetch?: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
}

const NOW = '2026-12-02T12:00:00Z';

async function mount(popups: StorefrontPopup[], o: Options = {}) {
  const html = (await renderPopups(popups)).replace(/<(style|script)[\s\S]*?<\/\1>/g, '');
  const doc = new Doc(o.storeBase ?? '');
  Node.doc = doc;
  parseInto(html, doc.body);
  doc.documentElement.scrollHeight = o.scrollHeight ?? 4000;
  const local = new Store(o.local, o.blocked);
  const session = new Store(o.session, o.blocked);
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const windowListeners: Record<string, Listener[]> = {};
  const fetchCalls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const win: Record<string, unknown> = {
    localStorage: local,
    sessionStorage: session,
    matchMedia: () => ({ matches: !!o.desktop }),
    innerHeight: 800,
    pageYOffset: 0,
    setTimeout: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    addEventListener: (type: string, fn: Listener) => (windowListeners[type] ??= []).push(fn),
    removeEventListener: (type: string, fn: Listener) => (windowListeners[type] = (windowListeners[type] ?? []).filter((f) => f !== fn)),
    fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
      fetchCalls.push({ url, body: init.body, headers: init.headers });
      return (o.fetch ?? (async () => ({ ok: true, json: async () => ({ ok: true }) })))(url, init);
    },
  };
  if (o.activeInput) {
    const typed = new Node('input');
    typed.value = 'half a search';
    doc.body.appendChild(typed);
    doc.activeElement = typed;
  }
  const clock = { now: () => Date.parse(o.now ?? NOW), parse: Date.parse };
  new Function('window', 'document', 'Date', POPUP_SCRIPT)(win, doc, clock);

  const dialogs = () => doc.body.querySelectorAll('[role="dialog"]');
  return {
    doc,
    local,
    session,
    timers,
    fetchCalls,
    windowListeners,
    scrollTo: (y: number) => {
      win.pageYOffset = y;
      for (const fn of windowListeners.scroll ?? []) fn({});
    },
    /** Run every timer that is waiting (and any that those schedule are left for the next call). */
    elapse: () => {
      for (const t of timers.splice(0)) t.fn();
    },
    dialogs,
    open: () => dialogs().length > 0,
    key: (key: string, shiftKey = false) => {
      const event: FakeEvent = { key, shiftKey, defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true) };
      doc.emit('keydown', event);
      return event;
    },
    settle: () => new Promise<void>((r) => setTimeout(r, 0)),
    bodyStyle: doc.body.style,
  };
}

const KEY = 'minshop_popup:pop_aaaaaaaaaa:h1';

describe('popup script: which popup, and how often', () => {
  it('does nothing on a page with no popup templates', async () => {
    const page = await mount([]);
    expect(page.timers).toHaveLength(0);
    expect(page.doc.listenerCount('mouseout')).toBe(0);
    expect(page.open()).toBe(false);
  });

  it('shows after the seconds the owner chose, not before', async () => {
    const page = await mount([popup({ trigger: { type: 'time', value: 12 } })]);
    expect(page.timers.map((t) => t.ms)).toEqual([12000]);
    expect(page.open()).toBe(false);
    page.elapse();
    expect(page.open()).toBe(true);
  });

  it('shows at once for 0 seconds', async () => {
    const page = await mount([popup({ trigger: { type: 'time', value: 0 } })]);
    expect(page.timers.map((t) => t.ms)).toEqual([0]);
  });

  describe('at most one popup per page view, the first the browser allows', () => {
    const first = popup({ id: 'pop_bbbbbbbbbb', heading: 'First', hash: 'b1', newsletter: null, type: 'announcement' });
    const second = popup({ id: 'pop_cccccccccc', heading: 'Second', hash: 'c1', newsletter: null, type: 'announcement' });
    const headingOfOpen = (page: Awaited<ReturnType<typeof mount>>) => page.dialogs()[0].querySelector('h2')?.textContent;

    it('shows only the first when both are allowed', async () => {
      const page = await mount([first, second]);
      expect(page.timers).toHaveLength(1);
      page.elapse();
      expect(page.dialogs()).toHaveLength(1);
      expect(headingOfOpen(page)).toBe('First');
    });

    it('moves on to the next one when the first has already been seen, and still shows just one', async () => {
      const page = await mount([popup({ ...first, frequency: { type: 'once', days: 7 } }), second], {
        local: { 'minshop_popup:pop_bbbbbbbbbb:b1': String(Date.parse('2026-11-01T00:00:00Z')) },
      });
      page.elapse();
      expect(page.dialogs()).toHaveLength(1);
      expect(headingOfOpen(page)).toBe('Second');
    });

    it('shows nothing when every candidate has been seen', async () => {
      const seen = { 'minshop_popup:pop_bbbbbbbbbb:b1': '1', 'minshop_popup:pop_cccccccccc:c1': '1' };
      const page = await mount(
        [popup({ ...first, frequency: { type: 'once', days: 7 } }), popup({ ...second, frequency: { type: 'once', days: 7 } })],
        { local: seen },
      );
      expect(page.timers).toHaveLength(0);
      expect(page.open()).toBe(false);
    });

    it('never opens a second one later, whatever fires', async () => {
      const page = await mount([first, second]);
      page.elapse();
      page.elapse();
      page.key('Escape');
      page.elapse();
      expect(page.dialogs()).toHaveLength(0);
    });
  });

  describe('frequency', () => {
    const DAY = 86_400_000;
    const at = (msAgo: number) => String(Date.parse(NOW) - msAgo);
    const shows = async (frequency: StorefrontPopup['frequency'], o: Options = {}) => {
      const page = await mount([popup({ frequency })], o);
      return page.timers.length === 1;
    };

    it('every visit: always, and remembers nothing', async () => {
      const page = await mount([popup({ frequency: { type: 'every_visit', days: 7 } })], { local: { [KEY]: at(1000) } });
      page.elapse();
      expect(page.open()).toBe(true);
      expect(page.local.map.get(KEY)).toBe(at(1000));
      expect(page.session.map.size).toBe(0);
    });

    it('once per session: remembered for the tab, not across tabs', async () => {
      const page = await mount([popup({ frequency: { type: 'session', days: 7 } })]);
      page.elapse();
      expect(page.session.map.get(KEY)).toBe('1');
      expect(page.local.map.has(KEY)).toBe(false);
      expect(await shows({ type: 'session', days: 7 }, { session: { [KEY]: '1' } })).toBe(false);
      expect(await shows({ type: 'session', days: 7 }, { local: { [KEY]: at(1000) } })).toBe(true);
    });

    it('once every N days: not before N days have passed, then again', async () => {
      expect(await shows({ type: 'days', days: 7 }, { local: { [KEY]: at(6 * DAY) } })).toBe(false);
      expect(await shows({ type: 'days', days: 7 }, { local: { [KEY]: at(7 * DAY) } })).toBe(true);
      expect(await shows({ type: 'days', days: 7 }, {})).toBe(true);
      const page = await mount([popup({ frequency: { type: 'days', days: 7 } })]);
      page.elapse();
      expect(page.local.map.get(KEY)).toBe(String(Date.parse(NOW)));
    });

    it('once ever: never again, however long ago', async () => {
      expect(await shows({ type: 'once', days: 7 }, { local: { [KEY]: at(900 * DAY) } })).toBe(false);
      expect(await shows({ type: 'once', days: 7 }, {})).toBe(true);
    });

    it('is keyed by store, popup and content: another store, another popup or other words are a different memory', async () => {
      const seen = { 'minshop_popup/s/other:pop_aaaaaaaaaa:h1': at(1000) };
      expect(await shows({ type: 'once', days: 7 }, { local: seen, storeBase: '/s/acme' })).toBe(true);
      expect(await shows({ type: 'once', days: 7 }, { local: { 'minshop_popup/s/acme:pop_aaaaaaaaaa:h1': at(1000) }, storeBase: '/s/acme' })).toBe(false);
      expect(await shows({ type: 'once', days: 7 }, { local: { 'minshop_popup:pop_zzzzzzzzzz:h1': at(1000) } })).toBe(true);
      expect(await shows({ type: 'once', days: 7 }, { local: { 'minshop_popup:pop_aaaaaaaaaa:OLD': at(1000) } })).toBe(true);
    });

    it("forgets the old words' memory when the popup was rewritten, and leaves other stores' keys alone", async () => {
      const page = await mount([popup({ frequency: { type: 'once', days: 7 } })], {
        local: {
          'minshop_popup:pop_aaaaaaaaaa:OLD': at(1000),
          'minshop_popup:pop_aaaaaaaaaa:OLD:done': '1',
          'minshop_popup/s/other:pop_aaaaaaaaaa:OLD': at(1000),
          unrelated: 'x',
        },
      });
      expect([...page.local.map.keys()].sort()).toEqual(['minshop_popup/s/other:pop_aaaaaaaaaa:OLD', 'unrelated']);
    });

    it('does not show a popup that has to be remembered when the browser will not remember', async () => {
      for (const type of ['session', 'days', 'once'] as const) {
        expect(await shows({ type, days: 7 }, { blocked: true }), type).toBe(false);
      }
      expect(await shows({ type: 'every_visit', days: 7 }, { blocked: true })).toBe(true);
    });

    it('never shows again to someone who signed up (the done marker), whatever the frequency', async () => {
      expect(await shows({ type: 'every_visit', days: 7 }, { local: { [`${KEY}:done`]: '1' } })).toBe(false);
    });
  });

  describe('schedule, re-checked in the browser because the page may be cached', () => {
    it('hides a popup whose end has passed and one that has not started', async () => {
      expect((await mount([popup({ endsAt: '2026-12-02T11:59:59.000Z' })])).timers).toHaveLength(0);
      expect((await mount([popup({ endsAt: '2026-12-02T12:00:00.000Z' })])).timers).toHaveLength(0);
      expect((await mount([popup({ endsAt: '2026-12-02T12:00:01.000Z' })])).timers).toHaveLength(1);
      expect((await mount([popup({ startsAt: '2026-12-02T12:00:01.000Z' })])).timers).toHaveLength(0);
      expect((await mount([popup({ startsAt: '2026-12-02T12:00:00.000Z' })])).timers).toHaveLength(1);
    });
  });
});

describe('popup script: triggers', () => {
  const exit = (value = 8) => popup({ trigger: { type: 'exit', value } });
  const leave = (page: Awaited<ReturnType<typeof mount>>, event: Record<string, unknown>) => page.doc.emit('mouseout', event);

  it('exit intent on a desktop waits for the pointer to leave through the top of the window', async () => {
    const page = await mount([exit()], { desktop: true });
    expect(page.timers).toHaveLength(0);
    expect(page.doc.listenerCount('mouseout')).toBe(1);
    leave(page, { relatedTarget: {}, clientY: 0 }); // moved onto another element
    leave(page, { relatedTarget: null, clientY: 300 }); // left through the side or bottom
    expect(page.open()).toBe(false);
    leave(page, { relatedTarget: null, clientY: -2 });
    expect(page.open()).toBe(true);
    expect(page.doc.listenerCount('mouseout')).toBe(0);
  });

  it('falls back to the seconds trigger where there is no mouse (phones, tablets)', async () => {
    const page = await mount([exit(8)], { desktop: false });
    expect(page.doc.listenerCount('mouseout')).toBe(0);
    expect(page.timers.map((t) => t.ms)).toEqual([8000]);
    page.elapse();
    expect(page.open()).toBe(true);
  });

  it('only a time trigger starts a timer on a desktop, and a mouse is never needed for it', async () => {
    const page = await mount([popup({ trigger: { type: 'time', value: 4 } })], { desktop: true });
    expect(page.timers.map((t) => t.ms)).toEqual([4000]);
    expect(page.doc.listenerCount('mouseout')).toBe(0);
  });

  it('scroll waits for the chosen share of the page', async () => {
    const page = await mount([popup({ trigger: { type: 'scroll', value: 50 } })], { scrollHeight: 1800 }); // 1000px of travel
    expect(page.timers).toHaveLength(0);
    page.scrollTo(499);
    expect(page.open()).toBe(false);
    page.scrollTo(500);
    expect(page.open()).toBe(true);
    expect(page.windowListeners.scroll).toHaveLength(0);
  });

  it('scroll cannot fire on a page too short to scroll', async () => {
    const page = await mount([popup({ trigger: { type: 'scroll', value: 10 } })], { scrollHeight: 700 });
    page.scrollTo(0);
    expect(page.open()).toBe(false);
  });

  it('waits while the shopper is typing, instead of taking their focus', async () => {
    const page = await mount([popup({ trigger: { type: 'time', value: 1 } })], { activeInput: true });
    page.elapse();
    expect(page.open()).toBe(false);
    expect(page.timers).toHaveLength(1); // looking again in a second
    page.doc.activeElement = page.doc.body; // they finished
    page.elapse();
    expect(page.open()).toBe(true);
  });
});

describe('popup script: the dialog', () => {
  const openPage = async (o: Options = {}, p: StorefrontPopup = popup()) => {
    const page = await mount([p], o);
    page.elapse();
    return page;
  };
  const dialogOf = (page: Awaited<ReturnType<typeof mount>>) => page.dialogs()[0];
  const buttonByLabel = (page: Awaited<ReturnType<typeof mount>>, label: string) =>
    dialogOf(page).querySelectorAll('button').find((b) => b.getAttribute('aria-label') === label)!;

  it('moves focus into the dialog when it opens', async () => {
    const page = await openPage();
    expect(page.doc.activeElement).toBe(dialogOf(page));
    expect(dialogOf(page).getAttribute('aria-modal')).toBe('true');
  });

  it('does not touch the page: no scroll lock, no style on the body', async () => {
    const page = await openPage();
    expect(page.bodyStyle).toEqual({});
    expect(page.doc.documentElement.style).toEqual({});
  });

  it('closes on Escape', async () => {
    const page = await openPage();
    const event = page.key('Escape');
    expect(event.defaultPrevented).toBe(true);
    expect(page.open()).toBe(false);
    expect(page.doc.listenerCount('keydown')).toBe(0);
    expect(page.doc.listenerCount('focusin')).toBe(0);
  });

  it('closes from the close button, and from the backdrop of a modal', async () => {
    const viaButton = await openPage();
    buttonByLabel(viaButton, 'Close').click();
    expect(viaButton.open()).toBe(false);

    const viaBackdrop = await openPage();
    viaBackdrop.doc.body.querySelector('[data-popup-backdrop]')!.click();
    expect(viaBackdrop.open()).toBe(false);
  });

  it('returns focus to what had it before it opened', async () => {
    const page = await mount([popup({ trigger: { type: 'exit', value: 5 } })], { desktop: true });
    const search = new Node('a', { href: '/search' });
    page.doc.body.appendChild(search);
    search.focus();
    page.doc.emit('mouseout', { relatedTarget: null, clientY: 0 });
    expect(page.doc.activeElement).toBe(dialogOf(page));
    page.key('Escape');
    expect(page.doc.activeElement).toBe(search);
  });

  it('leaves focus alone when nothing in particular had it', async () => {
    const page = await openPage();
    page.key('Escape');
    expect(page.doc.activeElement).toBe(page.doc.body);
  });

  describe('focus trap', () => {
    it('Tab on the last control wraps to the first, and Shift+Tab on the first wraps to the last', async () => {
      const page = await openPage();
      const close = buttonByLabel(page, 'Close');
      const submit = dialogOf(page).querySelector('button[type="submit"]')!;
      const email = dialogOf(page).querySelector('input[name="email"]')!;

      submit.focus();
      const forward = page.key('Tab');
      expect(forward.defaultPrevented).toBe(true);
      expect(page.doc.activeElement).toBe(close);

      close.focus();
      const back = page.key('Tab', true);
      expect(back.defaultPrevented).toBe(true);
      expect(page.doc.activeElement).toBe(submit);

      // In the middle the browser's own order is left alone.
      email.focus();
      expect(page.key('Tab').defaultPrevented).toBe(false);
    });

    it('skips the honeypot, which no one can reach', async () => {
      const page = await openPage();
      const honeypot = dialogOf(page).querySelector('input[name="company_website"]')!;
      const submit = dialogOf(page).querySelector('button[type="submit"]')!;
      submit.focus();
      page.key('Tab');
      expect(page.doc.activeElement).not.toBe(honeypot);
    });

    it('pulls focus back when it escapes to the page', async () => {
      const page = await openPage();
      const outside = new Node('a', { href: '/x' });
      page.doc.body.appendChild(outside);
      outside.focus();
      expect(page.doc.activeElement).toBe(dialogOf(page));
    });

    it('Tab from outside the dialog enters it', async () => {
      const page = await openPage();
      page.doc.activeElement = page.doc.body;
      const event = page.key('Tab');
      expect(event.defaultPrevented).toBe(true);
      expect(dialogOf(page).contains(page.doc.activeElement)).toBe(true);
    });
  });
});

describe('popup script: the newsletter form', () => {
  const field = (page: Awaited<ReturnType<typeof mount>>, selector: string) => page.dialogs()[0].querySelector(selector)!;
  const fill = (page: Awaited<ReturnType<typeof mount>>, email: string, trap = '') => {
    field(page, 'input[name="email"]').value = email;
    field(page, 'input[name="company_website"]').value = trap;
  };
  const submit = (page: Awaited<ReturnType<typeof mount>>) => {
    const event: FakeEvent = { defaultPrevented: false, preventDefault: () => void (event.defaultPrevented = true) };
    field(page, '[data-popup-form]').emit('submit', event);
    return event;
  };
  const opened = async (o: Options = {}) => {
    const page = await mount([popup()], o);
    page.elapse();
    return page;
  };

  it('refuses an address that is not one, inline, without a request, and says so to screen readers', async () => {
    const page = await opened();
    fill(page, 'not-an-email');
    expect(submit(page).defaultPrevented).toBe(true);
    expect(page.fetchCalls).toHaveLength(0);
    const error = field(page, '[data-popup-error]');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toMatch(/valid email/i);
    expect(error.getAttribute('role')).toBe('alert');
    expect(field(page, 'input[name="email"]').getAttribute('aria-invalid')).toBe('true');
    expect(page.doc.activeElement).toBe(field(page, 'input[name="email"]'));
  });

  it('posts the address and the honeypot to the store-addressed endpoint, then confirms and never shows again', async () => {
    const page = await opened();
    fill(page, '  me@example.com ');
    submit(page);
    expect(page.fetchCalls).toHaveLength(1);
    expect(page.fetchCalls[0].url).toBe('/s/acme/api/popups/pop_aaaaaaaaaa/signup');
    expect(page.fetchCalls[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(page.fetchCalls[0].body).toBe('email=me%40example.com&company_website=');
    await page.settle();
    expect(field(page, '[data-popup-form]').hidden).toBe(true);
    const success = field(page, '[data-popup-success]');
    expect(success.hidden).toBe(false);
    expect(success.textContent).toBe('Thanks, you are in!');
    expect(page.doc.activeElement).toBe(success);
    expect(page.local.map.get(`${KEY}:done`)).toBe('1');
    // The next page view (a new script run with this memory) shows nothing.
    const next = await mount([popup({ frequency: { type: 'every_visit', days: 7 } })], { local: Object.fromEntries(page.local.map) });
    expect(next.timers).toHaveLength(0);
  });

  it('shows the error the server gave (rate limit, invalid) and lets them try again', async () => {
    const page = await opened({ fetch: async () => ({ ok: false, json: async () => ({ ok: false, error: 'Too many attempts. Please try again in a few minutes.' }) }) });
    fill(page, 'me@example.com');
    submit(page);
    await page.settle();
    expect(field(page, '[data-popup-error]').textContent).toBe('Too many attempts. Please try again in a few minutes.');
    expect(field(page, '[data-popup-error]').hidden).toBe(false);
    expect(field(page, 'button[type="submit"]').disabled).toBe(false);
    expect(field(page, '[data-popup-form]').hidden).toBe(false);
    expect(page.local.map.has(`${KEY}:done`)).toBe(false);
  });

  it('says so when the network fails', async () => {
    const page = await opened({ fetch: async () => { throw new Error('offline'); } });
    fill(page, 'me@example.com');
    submit(page);
    await page.settle();
    expect(field(page, '[data-popup-error]').textContent).toMatch(/try again/i);
    expect(field(page, 'button[type="submit"]').disabled).toBe(false);
  });

  it('sends a filled honeypot along, for the server to refuse', async () => {
    const page = await opened();
    fill(page, 'me@example.com', 'http://spam.example');
    submit(page);
    expect(page.fetchCalls[0].body).toBe('email=me%40example.com&company_website=http%3A%2F%2Fspam.example');
  });
});
