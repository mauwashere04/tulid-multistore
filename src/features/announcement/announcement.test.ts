import { describe, expect, it } from 'vitest';
import { contrastRatio, contrastWarning } from './contrast';
import { isWithinWindow, utcToZonedLocal, zonedLocalToUtc } from './schedule';
import {
  announcementRows,
  announcementVersion,
  buildAnnouncementView,
  parseAnnouncementSettings,
  validateAnnouncementForm,
  type AnnouncementConfig,
} from './announcement';

const base: AnnouncementConfig = {
  enabled: true,
  text: 'Free shipping over $50',
  href: '',
  linkLabel: '',
  bgColor: '',
  textColor: '',
  startsAt: '',
  endsAt: '',
  dismissible: false,
};
const cfg = (o: Partial<AnnouncementConfig> = {}): AnnouncementConfig => ({ ...base, ...o });
const rows = (r: Array<[string, string]>) => new Map(r);
const opts = {
  resolveHref: (p: string) => `/s/acme${p}`,
  internalOrigins: ['https://shop.example.com'],
};

describe('contrast', () => {
  it('is 21:1 for black on white and 1:1 for identical colours', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#336699', '#336699')).toBeCloseTo(1, 5);
  });

  it('warns below 4.5:1 and stays quiet at or above it', () => {
    // #777777 on white is 4.48:1 (just under); #767676 is 4.54:1 (just over).
    expect(contrastWarning('#ffffff', '#777777')).toMatch(/4\.5:1/);
    expect(contrastWarning('#ffffff', '#767676')).toBeNull();
  });

  it('does not throw on a half-typed colour', () => {
    expect(contrastWarning('#12', '#ffffff')).toBeNull();
  });
});

describe('schedule time zones', () => {
  it('converts store-local time to UTC across standard and daylight time', () => {
    expect(zonedLocalToUtc('2026-12-01T09:00', 'America/New_York')).toBe('2026-12-01T14:00:00.000Z');
    expect(zonedLocalToUtc('2026-07-01T09:00', 'America/New_York')).toBe('2026-07-01T13:00:00.000Z');
    expect(zonedLocalToUtc('2026-12-01T09:00', 'Asia/Kolkata')).toBe('2026-12-01T03:30:00.000Z');
    expect(zonedLocalToUtc('2026-12-01T09:00', 'UTC')).toBe('2026-12-01T09:00:00.000Z');
  });

  it('round-trips UTC back to the local input value', () => {
    expect(utcToZonedLocal('2026-12-01T14:00:00.000Z', 'America/New_York')).toBe('2026-12-01T09:00');
    expect(utcToZonedLocal('', 'UTC')).toBe('');
  });

  it('rejects impossible dates', () => {
    expect(zonedLocalToUtc('2026-02-30T09:00', 'UTC')).toBeNull();
    expect(zonedLocalToUtc('tomorrow', 'UTC')).toBeNull();
  });

  it('is open before nothing, during, and closed after (end is exclusive)', () => {
    const start = '2026-12-01T00:00:00.000Z';
    const end = '2026-12-02T00:00:00.000Z';
    expect(isWithinWindow(start, end, new Date('2026-11-30T23:59:59Z'))).toBe(false);
    expect(isWithinWindow(start, end, new Date('2026-12-01T00:00:00Z'))).toBe(true);
    expect(isWithinWindow(start, end, new Date('2026-12-01T12:00:00Z'))).toBe(true);
    expect(isWithinWindow(start, end, new Date('2026-12-02T00:00:00Z'))).toBe(false);
    expect(isWithinWindow('', '', new Date('2030-01-01T00:00:00Z'))).toBe(true);
    expect(isWithinWindow('', end, new Date('2026-12-01T12:00:00Z'))).toBe(true);
    expect(isWithinWindow(start, '', new Date('2026-11-01T12:00:00Z'))).toBe(false);
  });
});

describe('validateAnnouncementForm', () => {
  const ok = (input: Record<string, string | undefined>, tz = 'UTC') => {
    const r = validateAnnouncementForm(input, tz);
    if (!r.ok) throw new Error(JSON.stringify(r.errors));
    return r.value;
  };
  const errors = (input: Record<string, string | undefined>, tz = 'UTC') => {
    const r = validateAnnouncementForm(input, tz);
    if (r.ok) throw new Error('expected errors');
    return r.errors;
  };

  it('accepts a minimal message and normalises colours to lower case', () => {
    const v = ok({ enabled: '1', text: '  Sale  ', bg_color: '#AABBCC', text_color: '#000000' });
    expect(v).toMatchObject({ enabled: true, text: 'Sale', bgColor: '#aabbcc', textColor: '#000000' });
  });

  it('keeps the text while the bar is switched off, and does not require text then', () => {
    expect(ok({ text: 'Kept', enabled: undefined })).toMatchObject({ enabled: false, text: 'Kept' });
    expect(ok({ text: '', enabled: undefined }).enabled).toBe(false);
  });

  it('requires a message to turn the bar on', () => {
    expect(errors({ enabled: '1', text: '   ' }).text).toBeTruthy();
  });

  it('enforces the 200 character limit instead of silently cutting', () => {
    expect(ok({ enabled: '1', text: 'x'.repeat(200) }).text).toHaveLength(200);
    expect(errors({ enabled: '1', text: 'x'.repeat(201) }).text).toMatch(/200/);
  });

  it('allows relative paths and http(s) URLs only', () => {
    for (const good of ['/sale', '/categories/sale?x=1#top', 'https://example.com/a', 'http://example.com']) {
      expect(ok({ enabled: '1', text: 'x', href: good }).href).toBe(good);
    }
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'ftp://x.test', 'sale', '/a b', 'https://']) {
      expect(errors({ enabled: '1', text: 'x', href: bad }).href, bad).toBeTruthy();
    }
  });

  it('rejects a link label with no link, and a long one', () => {
    expect(errors({ enabled: '1', text: 'x', link_label: 'Shop' }).linkLabel).toBeTruthy();
    expect(errors({ enabled: '1', text: 'x', href: '/a', link_label: 'y'.repeat(41) }).linkLabel).toBeTruthy();
    expect(ok({ enabled: '1', text: 'x', href: '/a', link_label: 'Shop now' }).linkLabel).toBe('Shop now');
  });

  it('requires #RRGGBB colours', () => {
    for (const bad of ['red', '#fff', '#12345g', 'ffffff', '#ffffffff']) {
      expect(errors({ enabled: '1', text: 'x', bg_color: bad }).bgColor, bad).toBeTruthy();
      expect(errors({ enabled: '1', text: 'x', text_color: bad }).textColor, bad).toBeTruthy();
    }
  });

  it('stores the schedule in UTC, entered in the store time zone', () => {
    const v = ok(
      { enabled: '1', text: 'x', starts_at: '2026-12-01T09:00', ends_at: '2026-12-05T18:30' },
      'America/New_York',
    );
    expect(v.startsAt).toBe('2026-12-01T14:00:00.000Z');
    expect(v.endsAt).toBe('2026-12-05T23:30:00.000Z');
  });

  it('requires the end to be after the start', () => {
    const e = errors({ enabled: '1', text: 'x', starts_at: '2026-12-05T09:00', ends_at: '2026-12-05T09:00' });
    expect(e.endsAt).toMatch(/after/);
    expect(errors({ enabled: '1', text: 'x', starts_at: '2026-12-06T09:00', ends_at: '2026-12-05T09:00' }).endsAt).toBeTruthy();
    expect(errors({ enabled: '1', text: 'x', starts_at: 'soon' }).startsAt).toBeTruthy();
  });

  it('reports every problem at once', () => {
    const e = errors({ enabled: '1', text: '', href: 'nope', bg_color: 'red' });
    expect(Object.keys(e).sort()).toEqual(['bgColor', 'href', 'text']);
  });

  it('reads the dismissible checkbox', () => {
    expect(ok({ text: 'x', dismissible: '1' }).dismissible).toBe(true);
    expect(ok({ text: 'x' }).dismissible).toBe(false);
  });
});

describe('settings rows', () => {
  it('round-trips a full config through the stored rows', () => {
    const full = cfg({
      href: '/sale',
      linkLabel: 'Shop',
      bgColor: '#112233',
      textColor: '#ffffff',
      startsAt: '2026-12-01T14:00:00.000Z',
      endsAt: '2026-12-05T23:30:00.000Z',
      dismissible: true,
    });
    const stored = new Map<string, string>();
    for (const [key, value] of announcementRows(full)) if (value !== null) stored.set(key, value);
    expect(parseAnnouncementSettings(stored)).toEqual(full);
  });

  it('treats a store that only ever had text as ON (no migration needed)', () => {
    const parsed = parseAnnouncementSettings(rows([['announcement', 'Old message'], ['announcement_href', '/old']]));
    expect(parsed).toMatchObject({ enabled: true, text: 'Old message', href: '/old', dismissible: false, bgColor: '' });
  });

  it('keeps the text but reports off when switched off', () => {
    const parsed = parseAnnouncementSettings(rows([['announcement', 'Kept'], ['announcement_enabled', '0']]));
    expect(parsed).toMatchObject({ enabled: false, text: 'Kept' });
  });

  it('ignores corrupt stored values instead of rendering them', () => {
    const parsed = parseAnnouncementSettings(
      rows([
        ['announcement', 'x'],
        ['announcement_href', 'javascript:alert(1)'],
        ['announcement_bg', 'red; background:url(x)'],
        ['announcement_start', 'garbage'],
      ]),
    );
    expect(parsed).toMatchObject({ href: '', bgColor: '', startsAt: '' });
  });

  it('writes defaults as deletions so the table stays tidy', () => {
    const map = new Map(announcementRows(cfg()));
    expect(map.get('announcement_enabled')).toBeNull();
    expect(map.get('announcement_dismissible')).toBeNull();
    expect(map.get('announcement')).toBe('Free shipping over $50');
    expect(new Map(announcementRows(cfg({ enabled: false }))).get('announcement_enabled')).toBe('0');
  });
});

describe('announcementVersion', () => {
  it('changes when the text, link or label changes', () => {
    const a = announcementVersion(cfg());
    expect(announcementVersion(cfg({ text: 'Free shipping over $60' }))).not.toBe(a);
    expect(announcementVersion(cfg({ href: '/sale' }))).not.toBe(a);
    expect(announcementVersion(cfg({ href: '/sale', linkLabel: 'Go' }))).not.toBe(announcementVersion(cfg({ href: '/sale' })));
  });

  it('stays the same when only presentation or schedule changes, so a dismissal survives', () => {
    const a = announcementVersion(cfg());
    expect(announcementVersion(cfg({ bgColor: '#000000', textColor: '#ffffff', dismissible: true, endsAt: '2030-01-01T00:00:00.000Z' }))).toBe(a);
  });

  it('is a short url-safe token', () => {
    expect(announcementVersion(cfg())).toMatch(/^[0-9a-z]{1,8}$/);
  });
});

describe('buildAnnouncementView', () => {
  const now = new Date('2026-12-02T12:00:00Z');

  it('is hidden when off, empty, or outside the window', () => {
    expect(buildAnnouncementView(cfg({ enabled: false }), now, opts)).toBeNull();
    expect(buildAnnouncementView(cfg({ text: '' }), now, opts)).toBeNull();
    expect(buildAnnouncementView(cfg({ startsAt: '2026-12-03T00:00:00.000Z' }), now, opts)).toBeNull();
    expect(buildAnnouncementView(cfg({ endsAt: '2026-12-02T12:00:00.000Z' }), now, opts)).toBeNull();
  });

  it('is shown during the window', () => {
    const v = buildAnnouncementView(cfg({ startsAt: '2026-12-01T00:00:00.000Z', endsAt: '2026-12-03T00:00:00.000Z' }), now, opts);
    expect(v).toMatchObject({ text: 'Free shipping over $50', endsAt: '2026-12-03T00:00:00.000Z' });
  });

  it('routes an internal path through the store address and keeps it in the same tab', () => {
    const v = buildAnnouncementView(cfg({ href: '/sale' }), now, opts);
    expect(v).toMatchObject({ href: '/s/acme/sale', external: false });
  });

  it('treats the store\'s own absolute URL as internal and any other host as external', () => {
    expect(buildAnnouncementView(cfg({ href: 'https://shop.example.com/sale' }), now, opts)).toMatchObject({
      href: 'https://shop.example.com/sale',
      external: false,
    });
    expect(buildAnnouncementView(cfg({ href: 'https://other.example.org/x' }), now, opts)).toMatchObject({
      href: 'https://other.example.org/x',
      external: true,
    });
  });

  it('omits empty optional parts as null', () => {
    const v = buildAnnouncementView(cfg(), now, opts);
    expect(v).toMatchObject({ href: null, linkLabel: null, bgColor: null, textColor: null, endsAt: null, dismissible: false });
  });
});
