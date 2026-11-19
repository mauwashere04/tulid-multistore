import { describe, expect, it } from 'vitest';
import {
  ABOUT_MAX,
  ADDRESS_MAX,
  COPYRIGHT_MAX,
  DEFAULT_COPYRIGHT,
  DEFAULT_FOOTER,
  NETWORKS,
  NETWORK_IDS,
  PHONE_MAX,
  URL_MAX,
  buildFooterInfo,
  copyrightError,
  currentYear,
  emailError,
  footerRows,
  mailtoHref,
  moveNetwork,
  normalizeOrder,
  orderedNetworks,
  parseFooterSettings,
  phoneError,
  readFooterForm,
  renderCopyright,
  socialUrlError,
  telHref,
  validateFooterForm,
  type FooterSettings,
} from './footer';

/** The domains the spec names for each network, and a link that is on each. */
const GOOD: Record<string, string[]> = {
  facebook: ['https://facebook.com/acme', 'https://www.facebook.com/acme', 'https://m.facebook.com/acme/'],
  instagram: ['https://instagram.com/acme', 'https://www.instagram.com/acme/'],
  tiktok: ['https://tiktok.com/@acme', 'https://www.tiktok.com/@acme'],
  x: ['https://x.com/acme', 'https://twitter.com/acme', 'https://www.twitter.com/acme'],
  youtube: ['https://youtube.com/@acme', 'https://www.youtube.com/channel/UC123'],
  pinterest: ['https://pinterest.com/acme', 'https://www.pinterest.com/acme/'],
  linkedin: ['https://linkedin.com/company/acme', 'https://www.linkedin.com/company/acme'],
  whatsapp: ['https://wa.me/639171234567', 'https://api.whatsapp.com/send?phone=639171234567'],
  shopee: ['https://shopee.ph/acme', 'https://www.shopee.ph/acme'],
  lazada: ['https://lazada.com.ph/shop/acme', 'https://www.lazada.com.ph/shop/acme'],
};

describe('the networks', () => {
  it('are the ten the footer offers, in this order, each with its domains', () => {
    expect(NETWORK_IDS).toEqual(['facebook', 'instagram', 'tiktok', 'x', 'youtube', 'pinterest', 'linkedin', 'whatsapp', 'shopee', 'lazada']);
    expect(Object.fromEntries(NETWORKS.map((n) => [n.id, n.domains]))).toEqual({
      facebook: ['facebook.com'],
      instagram: ['instagram.com'],
      tiktok: ['tiktok.com'],
      x: ['x.com', 'twitter.com'],
      youtube: ['youtube.com'],
      pinterest: ['pinterest.com'],
      linkedin: ['linkedin.com'],
      whatsapp: ['wa.me', 'api.whatsapp.com'],
      shopee: ['shopee.ph'],
      lazada: ['lazada.com.ph'],
    });
    expect(new Set(GOOD ? Object.keys(GOOD) : []).size).toBe(NETWORKS.length);
  });
});

describe('social link validation', () => {
  describe.each(NETWORKS.map((n) => [n.id, n.label, n.domains] as const))('%s', (id, label, domains) => {
    it.each(GOOD[id])('accepts %s', (url) => {
      expect(socialUrlError(id, url)).toBeNull();
    });

    it('accepts an empty link: it hides the icon', () => {
      expect(socialUrlError(id, '')).toBeNull();
      expect(socialUrlError(id, '   ')).toBeNull();
    });

    it('names the network and its domains when the link is somewhere else', () => {
      const message = socialUrlError(id, 'https://example.com/acme');
      expect(message).toContain(label);
      expect(message).toContain(domains[0]);
    });

    it('refuses http:// (https only)', () => {
      expect(socialUrlError(id, GOOD[id][0].replace('https://', 'http://'))).toMatch(/https:\/\//);
    });

    it.each([
      (d: string) => `https://${d}.evil.example/acme`, // the network's name as a subdomain of someone else
      (d: string) => `https://evil-${d}/acme`, // a look-alike domain
      (d: string) => `https://not${d}/acme`,
      (d: string) => `https://${d}@evil.example/acme`, // the network as a login, the real host elsewhere
      (d: string) => `https://evil.example/${d}/acme`, // the network only in the path
      (d: string) => `https://${d}:8443/acme`, // an unusual port
      (d: string) => `https://user:pass@${d}/acme`, // credentials
    ])('refuses a look-alike (%#)', (make) => {
      expect(socialUrlError(id, make(domains[0]))).not.toBeNull();
    });
  });

  it('refuses another network\'s domain in this network\'s field', () => {
    expect(socialUrlError('facebook', 'https://instagram.com/acme')).toContain('Facebook');
    expect(socialUrlError('instagram', 'https://facebook.com/acme')).toContain('Instagram');
    expect(socialUrlError('x', 'https://x.com.evil.example/a')).not.toBeNull();
    expect(socialUrlError('whatsapp', 'https://whatsapp.com/acme')).not.toBeNull(); // only wa.me and api.whatsapp.com
    expect(socialUrlError('shopee', 'https://shopee.com/acme')).not.toBeNull(); // the Philippine store
    expect(socialUrlError('lazada', 'https://lazada.com/acme')).not.toBeNull();
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://instagram.com/x', '//instagram.com/x', 'instagram.com/acme', '@acme', 'https:/instagram.com', 'https://'])(
    'refuses %s',
    (url) => {
      expect(socialUrlError('instagram', url)).not.toBeNull();
    },
  );

  it('refuses spaces and control characters inside a link', () => {
    expect(socialUrlError('instagram', 'https://instagram.com/a b')).not.toBeNull();
    expect(socialUrlError('instagram', 'https://instagram.com/a\tb')).not.toBeNull();
    expect(socialUrlError('instagram', 'https://instagram.com/a\\b')).not.toBeNull();
  });

  it('is case-insensitive about the scheme and host', () => {
    expect(socialUrlError('instagram', 'HTTPS://WWW.INSTAGRAM.COM/Acme')).toBeNull();
  });

  it('limits the length', () => {
    expect(socialUrlError('instagram', `https://instagram.com/${'a'.repeat(URL_MAX)}`)).toMatch(/characters/);
    expect(socialUrlError('instagram', `https://instagram.com/${'a'.repeat(URL_MAX - 'https://instagram.com/'.length)}`)).toBeNull();
  });

  it('says so for a network that does not exist', () => {
    expect(socialUrlError('myspace', 'https://myspace.com/x')).toBe('Unknown network.');
  });
});

describe('contact fields', () => {
  it('email: an address, or empty', () => {
    for (const ok of ['', 'hello@acme.com', 'first.last+shop@sub.acme.ph']) expect(emailError(ok), ok).toBeNull();
    for (const bad of ['hello', 'hello@acme', 'a b@acme.com', '@acme.com', 'hello@@acme.com', `${'x'.repeat(250)}@acme.com`]) expect(emailError(bad), bad).not.toBeNull();
  });

  it('phone: digits, spaces and + ( ) - only', () => {
    for (const ok of ['', '+63 917 123 4567', '(02) 8123-4567', '09171234567', '+1-800-555-0100']) expect(phoneError(ok), ok).toBeNull();
    for (const bad of ['call me', '0917-123-ABCD', '+63.917.123.4567', '0917#1234567', '917 123 4567 ext 5', '12', '1'.repeat(21)]) {
      expect(phoneError(bad), bad).not.toBeNull();
    }
    expect(phoneError(`${'1'.repeat(PHONE_MAX)}1`)).toMatch(/characters/);
  });

  it('turns an email into mailto: and a phone into tel:', () => {
    expect(mailtoHref('hello@acme.com')).toBe('mailto:hello@acme.com');
    expect(mailtoHref("o'neil+shop@acme.com")).toBe('mailto:o%27neil+shop@acme.com');
    expect(mailtoHref('a?subject=x@acme.com')).not.toContain('?');
    expect(telHref('+63 (917) 123-4567')).toBe('tel:+639171234567');
    expect(telHref('(02) 8123-4567')).toBe('tel:0281234567');
  });
});

describe('copyright line', () => {
  it('defaults to "© {year} {store}"', () => {
    expect(DEFAULT_COPYRIGHT).toBe('© {year} {store}');
    expect(renderCopyright('', { year: 2026, store: 'Acme' })).toBe('© 2026 Acme');
    expect(renderCopyright('   ', { year: 2026, store: 'Acme' })).toBe('© 2026 Acme');
  });

  it('replaces {year} and {store}, every occurrence', () => {
    expect(renderCopyright('Copyright {year} by {store}. {store} {year}.', { year: 2027, store: 'Acme Mugs' })).toBe('Copyright 2027 by Acme Mugs. Acme Mugs 2027.');
    expect(renderCopyright('All rights reserved', { year: 2027, store: 'Acme' })).toBe('All rights reserved');
  });

  it('never re-expands what a store name contains', () => {
    expect(renderCopyright('{store} {year}', { year: 2026, store: '{year} & $& Co' })).toBe('{year} & $& Co 2026');
  });

  it('only knows {year} and {store}, and limits the length', () => {
    expect(copyrightError('')).toBeNull();
    expect(copyrightError('© {year} {store}')).toBeNull();
    expect(copyrightError('© {date}')).toMatch(/Unknown placeholder \{date\}/);
    expect(copyrightError('x'.repeat(COPYRIGHT_MAX + 1))).toMatch(/characters/);
    // An invalid template saved by hand renders as the default rather than as raw braces.
    expect(renderCopyright('© {date}', { year: 2026, store: 'Acme' })).toBe('© 2026 Acme');
  });

  it('takes the year from the store time zone', () => {
    const newYearsEveUtc = new Date('2026-12-31T20:00:00Z');
    expect(currentYear(newYearsEveUtc, 'UTC')).toBe(2026);
    expect(currentYear(newYearsEveUtc, 'Asia/Manila')).toBe(2027); // already January 1 there
    expect(currentYear(newYearsEveUtc, 'Not/AZone')).toBe(2026);
  });
});

describe('the form', () => {
  const order = [...NETWORK_IDS];
  const read = (input: Record<string, string>, o: readonly string[] = order) => readFooterForm(input, o);

  it('accepts a complete form and keeps the links that are set in the owner order', () => {
    const r = validateFooterForm(
      {
        social_instagram: ' https://instagram.com/acme ',
        social_facebook: 'https://facebook.com/acme',
        about: ' Hand-made mugs.\r\nShipped from Cebu. ',
        email: 'hello@acme.com',
        phone: '+63 917 123 4567',
        address: '1 Mango St\nCebu City',
        copyright: '',
      },
      ['instagram', 'facebook', ...NETWORK_IDS],
    );
    expect(r.ok && r.value).toEqual({
      socials: [
        { network: 'instagram', url: 'https://instagram.com/acme' },
        { network: 'facebook', url: 'https://facebook.com/acme' },
      ],
      about: 'Hand-made mugs.\nShipped from Cebu.',
      email: 'hello@acme.com',
      phone: '+63 917 123 4567',
      address: '1 Mango St\nCebu City',
      copyright: '',
    });
  });

  it('accepts an empty form: every field is optional', () => {
    const r = validateFooterForm({}, order);
    expect(r.ok && r.value).toEqual(DEFAULT_FOOTER);
  });

  it('reports every problem at once, keyed by field name', () => {
    const r = validateFooterForm(
      {
        social_facebook: 'https://evil.example/acme',
        social_instagram: 'http://instagram.com/acme',
        about: 'x'.repeat(ABOUT_MAX + 1),
        email: 'nope',
        phone: 'call me',
        address: 'y'.repeat(ADDRESS_MAX + 1),
        copyright: '© {nope}',
      },
      order,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['about', 'address', 'copyright', 'email', 'phone', 'social_facebook', 'social_instagram']);
  });

  it('enforces the length limits on the server whatever the browser allowed (inclusive)', () => {
    expect(validateFooterForm({ about: 'x'.repeat(ABOUT_MAX) }, order).ok).toBe(true);
    expect(validateFooterForm({ about: 'x'.repeat(ABOUT_MAX + 1) }, order).ok).toBe(false);
    expect(validateFooterForm({ address: 'y'.repeat(ADDRESS_MAX) }, order).ok).toBe(true);
    expect(validateFooterForm({ address: 'y'.repeat(ADDRESS_MAX + 1) }, order).ok).toBe(false);
    expect(validateFooterForm({ copyright: 'c'.repeat(COPYRIGHT_MAX) }, order).ok).toBe(true);
    expect(validateFooterForm({ copyright: 'c'.repeat(COPYRIGHT_MAX + 1) }, order).ok).toBe(false);
  });

  it('keeps only the valid parts for the live preview, while still reporting the rest', () => {
    const { value, errors } = read({ social_facebook: 'https://evil.example', social_instagram: 'https://instagram.com/acme', email: 'nope', phone: '+63 917 123 4567' });
    expect(value.socials).toEqual([{ network: 'instagram', url: 'https://instagram.com/acme' }]);
    expect(value.email).toBe('');
    expect(value.phone).toBe('+63 917 123 4567');
    expect(Object.keys(errors).sort()).toEqual(['email', 'social_facebook']);
  });

  it('ignores a link posted for a network that does not exist', () => {
    expect(read({ social_myspace: 'https://myspace.com/x' }).value.socials).toEqual([]);
  });

  describe('order', () => {
    it('lists the links that are set first, then the empty networks in the default order', () => {
      const socials = [
        { network: 'tiktok', url: 'https://tiktok.com/@a' },
        { network: 'facebook', url: 'https://facebook.com/a' },
      ];
      expect(orderedNetworks(socials)).toEqual(['tiktok', 'facebook', 'instagram', 'x', 'youtube', 'pinterest', 'linkedin', 'whatsapp', 'shopee', 'lazada']);
    });

    it('turns any posted order into every network exactly once', () => {
      expect(normalizeOrder(['lazada', 'bogus', 'lazada', 'facebook'])).toEqual(['lazada', 'facebook', ...NETWORK_IDS.filter((id) => id !== 'lazada' && id !== 'facebook')]);
      expect(normalizeOrder([])).toEqual([...NETWORK_IDS]);
    });

    it('is what the saved order follows', () => {
      const r = validateFooterForm({ social_facebook: 'https://facebook.com/a', social_lazada: 'https://lazada.com.ph/shop/a', social_x: 'https://x.com/a' }, ['lazada', 'x', 'facebook']);
      expect(r.ok && r.value.socials.map((s) => s.network)).toEqual(['lazada', 'x', 'facebook']);
    });

    it('moves a network one step and stops at the ends', () => {
      expect(moveNetwork(order, 'instagram', 'up').slice(0, 2)).toEqual(['instagram', 'facebook']);
      expect(moveNetwork(order, 'facebook', 'down').slice(0, 2)).toEqual(['instagram', 'facebook']);
      expect(moveNetwork(order, 'facebook', 'up')).toEqual(order);
      expect(moveNetwork(order, 'lazada', 'down')).toEqual(order);
      expect(moveNetwork(order, 'bogus', 'up')).toEqual(order);
    });
  });
});

describe('storage', () => {
  const full: FooterSettings = {
    socials: [
      { network: 'instagram', url: 'https://instagram.com/acme' },
      { network: 'facebook', url: 'https://facebook.com/acme' },
    ],
    about: 'Hand-made mugs.\nShipped from Cebu.',
    email: 'hello@acme.com',
    phone: '+63 917 123 4567',
    address: '1 Mango St',
    copyright: 'Copyright {year} {store}',
  };

  it('round-trips through its rows, storing defaults by absence', () => {
    const rows = footerRows(full);
    expect(Object.fromEntries(rows.map(([k, v]) => [k, v === null ? null : k === 'footer_socials' ? JSON.parse(v) : v]))).toMatchObject({
      footer_socials: full.socials,
      footer_about: full.about,
      footer_email: full.email,
      footer_phone: full.phone,
      footer_address: full.address,
      footer_copyright: full.copyright,
    });
    const map = new Map(rows.filter((r): r is [string, string] => r[1] !== null));
    expect(parseFooterSettings(map)).toEqual(full);
    expect(footerRows(DEFAULT_FOOTER).every(([, value]) => value === null)).toBe(true);
    expect(parseFooterSettings(new Map())).toEqual(DEFAULT_FOOTER);
  });

  it('drops anything corrupt or unsafe instead of rendering it', () => {
    const map = new Map([
      [
        'footer_socials',
        JSON.stringify([
          { network: 'facebook', url: 'javascript:alert(1)' },
          { network: 'instagram', url: 'https://evil.example/x' },
          { network: 'myspace', url: 'https://myspace.com/x' },
          { network: 'tiktok', url: 'https://tiktok.com/@ok' },
          { network: 'tiktok', url: 'https://tiktok.com/@duplicate' },
          'garbage',
          null,
        ]),
      ],
      ['footer_email', 'not an email'],
      ['footer_phone', 'call me'],
      ['footer_copyright', '© {bogus}'],
      ['footer_about', 'a'.repeat(1000)],
    ]);
    const parsed = parseFooterSettings(map);
    expect(parsed.socials).toEqual([{ network: 'tiktok', url: 'https://tiktok.com/@ok' }]);
    expect(parsed).toMatchObject({ email: '', phone: '', copyright: '' });
    expect(parsed.about).toHaveLength(ABOUT_MAX);
    expect(parseFooterSettings(new Map([['footer_socials', '{not json']])).socials).toEqual([]);
  });
});

describe('what the storefront gets', () => {
  const footer: FooterSettings = {
    socials: [
      { network: 'instagram', url: 'https://instagram.com/acme' },
      { network: 'x', url: 'https://x.com/acme' },
    ],
    about: 'Hand-made mugs.',
    email: 'hello@acme.com',
    phone: '+63 917 123 4567',
    address: '1 Mango St',
    copyright: '',
  };

  it('labels each social link "<Store> on <Network>", in the owner order', () => {
    const info = buildFooterInfo(footer, { storeName: 'Acme Mugs', year: 2026 });
    expect(info.socials).toEqual([
      { network: 'instagram', label: 'Instagram', href: 'https://instagram.com/acme', ariaLabel: 'Acme Mugs on Instagram' },
      { network: 'x', label: 'X', href: 'https://x.com/acme', ariaLabel: 'Acme Mugs on X' },
    ]);
  });

  it('builds the contact line from the parts that are set, in order, with mailto: and tel: links', () => {
    const info = buildFooterInfo(footer, { storeName: 'Acme', year: 2026 });
    expect(info.contact).toEqual([
      { kind: 'email', text: 'hello@acme.com', href: 'mailto:hello@acme.com' },
      { kind: 'phone', text: '+63 917 123 4567', href: 'tel:+639171234567' },
      { kind: 'address', text: '1 Mango St', href: null },
    ]);
    expect(buildFooterInfo({ ...footer, email: '', address: '' }, { storeName: 'Acme', year: 2026 }).contact.map((c) => c.kind)).toEqual(['phone']);
  });

  it('is empty but for the copyright when nothing is set', () => {
    expect(buildFooterInfo(DEFAULT_FOOTER, { storeName: 'Acme', year: 2026 })).toEqual({ about: '', contact: [], socials: [], copyright: '© 2026 Acme' });
  });

  it('renders {year} and {store} into the copyright line', () => {
    expect(buildFooterInfo({ ...footer, copyright: '© {year} {store}. Made in Cebu.' }, { storeName: 'Acme', year: 2030 }).copyright).toBe('© 2030 Acme. Made in Cebu.');
  });
});
