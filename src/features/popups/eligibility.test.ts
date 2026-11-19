import { describe, expect, it } from 'vitest';
import { isPopupEligible, popupCandidates, popupCoversPath } from './eligibility';
import { buildStorefrontPopups, type PopupViewOptions } from './view';
import { DEFAULT_POPUP, DEFAULT_SUBSCRIBE_LABEL, DEFAULT_SUCCESS_MESSAGE, type Popup } from './popup';

const NOW = new Date('2026-12-02T12:00:00Z');

let nextId = 1;
const popup = (o: Partial<Popup> = {}): Popup => {
  const id = nextId++;
  return {
    ...DEFAULT_POPUP,
    heading: `Popup ${id}`,
    id,
    publicId: `pop_${String(id).padStart(10, '0')}`,
    position: id,
    imageWidth: null,
    imageHeight: null,
    createdAt: '2026-12-01 00:00:00',
    updatedAt: '2026-12-01 00:00:00',
    ...o,
  };
};

describe('pages', () => {
  it('"all pages" covers every storefront page', () => {
    for (const path of ['/', '/products', '/products/mug', '/pages/about', '/categories/apparel', '/search', '/anything']) {
      expect(popupCoversPath({ pagesMode: 'all', paths: [] }, path), path).toBe(true);
    }
  });

  it('"home only" covers only the home page', () => {
    const home: Pick<Popup, 'pagesMode' | 'paths'> = { pagesMode: 'home', paths: [] };
    expect(popupCoversPath(home, '/')).toBe(true);
    expect(popupCoversPath(home, '/products')).toBe(false);
    expect(popupCoversPath(home, '/pages/about')).toBe(false);
  });

  it('"chosen pages" covers exactly those, ignoring a trailing slash, query and case', () => {
    const chosen: Pick<Popup, 'pagesMode' | 'paths'> = { pagesMode: 'paths', paths: ['/products/mug', '/Pages/About'] };
    expect(popupCoversPath(chosen, '/products/mug')).toBe(true);
    expect(popupCoversPath(chosen, '/products/mug/')).toBe(true);
    expect(popupCoversPath(chosen, '/products/mug?variant=2')).toBe(true);
    expect(popupCoversPath(chosen, '/pages/about')).toBe(true);
    expect(popupCoversPath(chosen, '/products/mugs')).toBe(false);
    expect(popupCoversPath(chosen, '/products')).toBe(false);
    expect(popupCoversPath(chosen, '/')).toBe(false);
  });

  it.each(['/cart', '/checkout', '/account', '/account/orders', '/app', '/app/popups', '/pay/otk_x', '/order/abc'])(
    'never covers %s, whatever the owner chose',
    (path) => {
      expect(popupCoversPath({ pagesMode: 'all', paths: [] }, path)).toBe(false);
      expect(popupCoversPath({ pagesMode: 'paths', paths: [path] }, path)).toBe(false);
    },
  );
});

describe('schedule', () => {
  const at = (startsAt: string, endsAt: string, now: string) => isPopupEligible({ ...DEFAULT_POPUP, startsAt, endsAt }, '/', new Date(now));

  it('opens at the start (inclusive) and closes at the end (exclusive)', () => {
    const [s, e] = ['2026-12-01T14:00:00.000Z', '2026-12-05T23:30:00.000Z'];
    expect(at(s, e, '2026-12-01T13:59:59Z')).toBe(false);
    expect(at(s, e, '2026-12-01T14:00:00Z')).toBe(true);
    expect(at(s, e, '2026-12-05T23:29:59Z')).toBe(true);
    expect(at(s, e, '2026-12-05T23:30:00Z')).toBe(false);
  });

  it('is open on a side that is empty', () => {
    expect(at('', '2026-12-05T00:00:00.000Z', '2026-01-01T00:00:00Z')).toBe(true);
    expect(at('2026-12-01T00:00:00.000Z', '', '2030-01-01T00:00:00Z')).toBe(true);
    expect(at('', '', '2030-01-01T00:00:00Z')).toBe(true);
  });

  it('is off when switched off, whatever the schedule says', () => {
    expect(isPopupEligible({ ...DEFAULT_POPUP, enabled: false }, '/', NOW)).toBe(false);
  });
});

describe('priority and the one-popup rule', () => {
  it('lists the eligible popups lowest position first, ties by id', () => {
    const a = popup({ position: 2 });
    const b = popup({ position: 0 });
    const c = popup({ position: 0 });
    const off = popup({ position: -1, enabled: false });
    const elsewhere = popup({ position: -2, pagesMode: 'home' });
    const early = popup({ position: -3, startsAt: '2027-01-01T00:00:00.000Z' });
    expect(popupCandidates([a, c, off, elsewhere, early, b], '/products/mug', NOW).map((p) => p.id)).toEqual([b.id, c.id, a.id]);
  });

  it('puts the owner-dragged first popup first on the page', () => {
    const second = popup({ position: 1 });
    const first = popup({ position: 0 });
    const view = buildStorefrontPopups([second, first], options('/'));
    expect(view?.map((p) => p.id)).toEqual([first.publicId, second.publicId]);
  });

  it('has nothing to render when no popup is eligible', () => {
    expect(buildStorefrontPopups([], options('/'))).toBeNull();
    expect(buildStorefrontPopups([popup({ enabled: false })], options('/'))).toBeNull();
    expect(buildStorefrontPopups([popup({ pagesMode: 'home' })], options('/products'))).toBeNull();
    expect(buildStorefrontPopups([popup({ endsAt: '2026-12-01T00:00:00.000Z' })], options('/'))).toBeNull();
    expect(buildStorefrontPopups([popup()], options('/cart'))).toBeNull();
    expect(buildStorefrontPopups([popup()], options('/checkout'))).toBeNull();
    expect(buildStorefrontPopups([popup()], options('/account/orders'))).toBeNull();
    expect(buildStorefrontPopups([popup()], options('/app/popups'))).toBeNull();
  });
});

function options(path: string): PopupViewOptions {
  return {
    path,
    now: NOW,
    resolveHref: (p) => `/s/acme${p}`,
    internalOrigins: ['https://acme.example'],
    imageUrl: (key) => `/images/${key}`,
    signupUrl: (id) => `/s/acme/api/popups/${id}/signup`,
  };
}

describe('storefront view', () => {
  it('addresses a promo button through the store, and opens other sites in a new tab', () => {
    const [inner] = buildStorefrontPopups([popup({ type: 'promo', buttonLabel: 'Shop', buttonHref: '/categories/sale' })], options('/'))!;
    expect(inner.button).toEqual({ label: 'Shop', href: '/s/acme/categories/sale', external: false });

    const [own] = buildStorefrontPopups([popup({ type: 'promo', buttonLabel: 'Shop', buttonHref: 'https://acme.example/sale' })], options('/'))!;
    expect(own.button).toMatchObject({ href: 'https://acme.example/sale', external: false });

    const [other] = buildStorefrontPopups([popup({ type: 'promo', buttonLabel: 'Visit', buttonHref: 'https://other.example/x' })], options('/'))!;
    expect(other.button).toMatchObject({ href: 'https://other.example/x', external: true });
  });

  it('gives only a newsletter popup a form, with defaults for the words the owner left empty', () => {
    const [news, promo, note] = buildStorefrontPopups(
      [popup({ type: 'newsletter' }), popup({ type: 'promo', buttonLabel: 'Go', buttonHref: '/x' }), popup({ type: 'announcement', body: 'Hi' })],
      options('/'),
    )!;
    expect(news.newsletter).toEqual({
      submitLabel: DEFAULT_SUBSCRIBE_LABEL,
      successMessage: DEFAULT_SUCCESS_MESSAGE,
      signupUrl: `/s/acme/api/popups/${news.id}/signup`,
    });
    expect(news.button).toBeNull();
    expect(promo.newsletter).toBeNull();
    expect(promo.button).not.toBeNull();
    expect(note.newsletter).toBeNull();
    expect(note.button).toBeNull();
  });

  it('resolves the image and carries the content hash and rules the browser needs', () => {
    const p = popup({ imageKey: 'media/abc.webp', imageWidth: 800, imageHeight: 600, triggerType: 'exit', triggerValue: 7, frequencyType: 'days', frequencyDays: 3, endsAt: '2026-12-05T00:00:00.000Z' });
    const [v] = buildStorefrontPopups([p], options('/'))!;
    expect(v.image).toEqual({ src: '/images/media/abc.webp', width: 800, height: 600 });
    expect(v.trigger).toEqual({ type: 'exit', value: 7 });
    expect(v.frequency).toEqual({ type: 'days', days: 3 });
    expect(v.endsAt).toBe('2026-12-05T00:00:00.000Z');
    expect(v.startsAt).toBeNull();
    expect(v.hash).toMatch(/^[0-9a-z]+$/);
  });
});
