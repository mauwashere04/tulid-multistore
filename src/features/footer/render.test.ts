import { describe, expect, it } from 'vitest';
import { footerInfoHtml } from './render';
import { SOCIAL_ICONS, socialIconSvg } from './icons';
import { DEFAULT_FOOTER, NETWORK_IDS, buildFooterInfo, currentYear, renderCopyright, type FooterSettings } from './footer';
import type { StorefrontFooterInfo } from '../storefront/models';

const info = (o: Partial<StorefrontFooterInfo> = {}): StorefrontFooterInfo => ({ about: '', contact: [], socials: [], copyright: '© 2026 Acme', ...o });
const build = (footer: Partial<FooterSettings>, store = 'Acme') => buildFooterInfo({ ...DEFAULT_FOOTER, ...footer }, { storeName: store, year: 2026 });

const full: FooterSettings = {
  socials: [
    { network: 'instagram', url: 'https://instagram.com/acme' },
    { network: 'whatsapp', url: 'https://wa.me/639171234567' },
  ],
  about: 'Hand-made mugs.\nShipped from Cebu.',
  email: 'hello@acme.com',
  phone: '+63 917 123 4567',
  address: '1 Mango St\nCebu City',
  copyright: '',
};

describe('empty fields render nothing', () => {
  it('a footer with nothing set is the copyright line alone: no list, no wrapper around nothing, no separator', () => {
    const html = footerInfoHtml(build({}));
    expect(html).toContain('data-footer-copyright');
    expect(html).toContain('© 2026 Acme');
    for (const absent of ['<ul', '<li', 'data-footer-about', 'data-footer-contact', 'data-footer-socials', '<a ', '<svg', 'mailto:', 'tel:']) {
      expect(html, absent).not.toContain(absent);
    }
    expect(html).not.toMatch(/<(p|div|ul|li|span)[^>]*><\/\1>/);
  });

  it.each([
    ['about', { about: 'Hello.' }, 'data-footer-about'],
    ['email', { email: 'hello@acme.com' }, 'data-footer-email'],
    ['phone', { phone: '+63 917 123 4567' }, 'data-footer-phone'],
    ['address', { address: '1 Mango St' }, 'data-footer-address'],
    ['a social link', { socials: [{ network: 'x', url: 'https://x.com/acme' }] }, 'data-footer-socials'],
  ] as const)('draws %s only when it is set', (_name, set, hook) => {
    expect(footerInfoHtml(build({}))).not.toContain(hook);
    expect(footerInfoHtml(build(set as Partial<FooterSettings>))).toContain(hook);
  });

  it('draws only the contact parts that are set, with no wrapper or separator for the missing ones', () => {
    const html = footerInfoHtml(build({ phone: '+63 917 123 4567' }));
    expect(html).toContain('data-footer-contact');
    expect(html.match(/<li/g)).toHaveLength(1);
    expect(html).toContain('data-footer-phone');
    expect(html).not.toMatch(/data-footer-(email|address)/);
    // Separators are spacing (gap classes), never characters between the items.
    for (const separator of ['·', '|', '•', '&middot;', '&bull;', ' / ']) expect(footerInfoHtml(build(full)), separator).not.toContain(separator);
  });

  it('draws nothing at all when there is nothing, not even an empty wrapper', () => {
    expect(footerInfoHtml(info({ copyright: '' }))).toBe('');
  });
});

describe('social links', () => {
  const html = footerInfoHtml(build(full, 'Acme Mugs'));
  const links = [...html.matchAll(/<a [^>]*data-network="[^"]*"[^>]*>/g)].map((m) => m[0]);

  it('are one link per network, in the owner order', () => {
    expect(links).toHaveLength(2);
    expect(links[0]).toContain('data-network="instagram"');
    expect(links[1]).toContain('data-network="whatsapp"');
  });

  it('are labelled "<Store> on <Network>"', () => {
    expect(links[0]).toContain('aria-label="Acme Mugs on Instagram"');
    expect(links[1]).toContain('aria-label="Acme Mugs on WhatsApp"');
  });

  it('open in a new tab with rel="noopener noreferrer"', () => {
    for (const link of links) {
      expect(link).toContain('target="_blank"');
      expect(link).toContain('rel="noopener noreferrer"');
    }
    expect(links[0]).toContain('href="https://instagram.com/acme"');
  });

  it('are 44px tap targets', () => {
    for (const link of links) expect(link).toMatch(/class="[^"]*\bh-11\b[^"]*\bw-11\b/);
  });

  it('carry an inline SVG hidden from assistive technology, so the label is the only name', () => {
    const svgs = html.match(/<svg[^>]*>/g) ?? [];
    expect(svgs).toHaveLength(2);
    for (const svg of svgs) expect(svg).toContain('aria-hidden="true"');
    expect(html).not.toContain('<img');
    expect(html).toContain('aria-label="Social media"');
  });

  it('use one shared icon file: every network has an icon, and the control draws it from there', () => {
    expect(Object.keys(SOCIAL_ICONS).sort()).toEqual([...NETWORK_IDS].sort());
    for (const id of NETWORK_IDS) {
      const svg = socialIconSvg(id);
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain(SOCIAL_ICONS[id]);
    }
    expect(html).toContain(SOCIAL_ICONS.instagram);
    expect(html).toContain(SOCIAL_ICONS.whatsapp);
  });

  it('draw every brand in currentColor at one size, with no colour of their own', () => {
    for (const id of NETWORK_IDS) {
      const svg = socialIconSvg(id);
      expect(svg, id).toContain('viewBox="0 0 24 24"');
      expect(svg, id).toContain('width="20" height="20"');
      expect(svg, id).toContain('fill="currentColor"');
      // Never a hard-coded colour: a theme (and its hover state) owns the colour.
      expect(svg, id).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i);
      expect(svg, id).toContain('aria-hidden="true"');
      expect(SOCIAL_ICONS[id].length, id).toBeGreaterThan(40);
    }
  });

  it('are real brand marks for the networks that have one (not the old generic glyphs)', () => {
    // The old Feather-style placeholders used a stroked "music note" for TikTok and two crossed lines for X.
    expect(SOCIAL_ICONS.tiktok).not.toContain('<circle');
    expect(SOCIAL_ICONS.x).not.toContain('<line');
    expect(SOCIAL_ICONS.x).toContain('M18.901 1.153');
  });

  it('keep the link labelled "<Store> on <Network>" while the picture stays hidden', () => {
    expect(html).toMatch(/<a [^>]*aria-label="[^"]+ on (Facebook|Instagram|TikTok|X|YouTube|LinkedIn|Pinterest|WhatsApp|Shopee|Lazada)"/);
  });
});

describe('the default copyright line', () => {
  it('is "© <year> <store>" when the footer text is empty, with the year taken from the clock at render time', () => {
    expect(renderCopyright('', { year: 2031, store: 'Acme' })).toBe('© 2031 Acme');
    expect(renderCopyright('   ', { year: 2031, store: 'Acme' })).toBe('© 2031 Acme');
    // The year is the store's calendar year at the moment of rendering, not a constant baked into the build.
    expect(currentYear(new Date('2026-12-31T20:00:00Z'), 'Asia/Manila')).toBe(2027);
    expect(currentYear(new Date('2026-12-31T20:00:00Z'), 'UTC')).toBe(2026);
    expect(currentYear(new Date('2030-06-01T00:00:00Z'), 'Not/AZone')).toBe(2030);
  });

  it('leaves no trailing space or dot when the store name is blank', () => {
    expect(renderCopyright('', { year: 2031, store: '' })).toBe('© 2031');
  });
});

describe('contact', () => {
  const html = footerInfoHtml(build(full));

  it('turns the email into a mailto: link and the phone into a tel: link', () => {
    expect(html).toMatch(/<a href="mailto:hello@acme\.com"[^>]*>hello@acme\.com<\/a>/);
    expect(html).toMatch(/<a href="tel:\+639171234567"[^>]*>\+63 917 123 4567<\/a>/);
  });

  it('shows the address as plain text, line breaks kept, not as a link', () => {
    expect(html).toMatch(/<li data-footer-address class="whitespace-pre-line">1 Mango St\nCebu City<\/li>/);
  });
});

describe('text', () => {
  it('shows the about text with its line breaks preserved', () => {
    const html = footerInfoHtml(build(full));
    expect(html).toMatch(/<p data-footer-about [^>]*whitespace-pre-line[^>]*>Hand-made mugs\.\nShipped from Cebu\.<\/p>/);
  });

  it('renders {year} and {store} in the copyright line', () => {
    expect(footerInfoHtml(build({ copyright: '© {year} {store} — all rights reserved' }, 'Acme Mugs'))).toContain('© 2026 Acme Mugs — all rights reserved');
    expect(footerInfoHtml(build({}, 'Acme Mugs'))).toContain('© 2026 Acme Mugs');
  });

  it('escapes everything the owner typed', () => {
    const html = footerInfoHtml(
      info({
        about: '<img src=x onerror=alert(1)> & "quoted"',
        contact: [{ kind: 'address', text: '<script>alert(1)</script>', href: null }],
        socials: [{ network: 'instagram', label: 'Instagram', href: 'https://instagram.com/a"onmouseover="alert(1)', ariaLabel: 'Acme" onclick="x on Instagram' }],
        copyright: '© <b>2026</b> Acme',
      }),
    );
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<b>');
    expect(html).not.toMatch(/"onmouseover=|"\s*onclick=/);
    expect(html).toContain('&lt;img src=x');
    expect(html).toContain('&amp; &quot;quoted&quot;');
  });

  it('lets a theme add its own text colour and link hover colour', () => {
    const html = footerInfoHtml(build(full), { className: 'text-gray-500', linkClass: 'hover:text-black' });
    expect(html).toMatch(/<div data-footer-info class="[^"]*text-gray-500"/);
    expect(html).toContain('hover:text-black');
    expect(html).not.toContain('hover:text-brand');
  });
});
