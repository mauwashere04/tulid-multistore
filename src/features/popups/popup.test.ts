import { describe, expect, it } from 'vitest';
import {
  BODY_MAX,
  DEFAULT_POPUP,
  HEADING_MAX,
  popupContentHash,
  popupToFormValues,
  rowToPopup,
  validatePopupForm,
  type PopupErrors,
  type PopupFormValues,
  type PopupRow,
} from './popup';
import { isValidEmail, normalizeEmail } from './email';
import { isExcludedPath, normalizePath, parsePaths } from './paths';
import { csvField, signupsCsv } from './csv';
import { frequencySummary, pagesSummary, popupStatus, triggerSummary } from './summary';

const TZ = 'America/New_York';

/** A form that validates, to be spoiled one field at a time. */
const base = (o: PopupFormValues = {}): PopupFormValues => ({
  enabled: '1',
  type: 'newsletter',
  heading: 'Join the list',
  body: 'New arrivals first.',
  image_key: '',
  button_label: '',
  button_href: '',
  success_message: '',
  trigger_type: 'time',
  trigger_value: '5',
  frequency_type: 'session',
  frequency_days: '7',
  pages_mode: 'all',
  paths: '',
  starts_at: '',
  ends_at: '',
  layout: 'modal',
  bg_color: '#ffffff',
  text_color: '#111827',
  ...o,
});

const errorsOf = (o: PopupFormValues): PopupErrors => {
  const r = validatePopupForm(base(o), TZ);
  return r.ok ? {} : r.errors;
};

describe('popup form validation', () => {
  it('accepts a complete newsletter popup and normalizes it', () => {
    const r = validatePopupForm(base({ bg_color: '#FFEEDD' }), TZ);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toMatchObject({ type: 'newsletter', heading: 'Join the list', bgColor: '#ffeedd', enabled: true, triggerValue: 5 });
    }
  });

  it('collects every problem at once', () => {
    const r = validatePopupForm(base({ heading: '', bg_color: 'red', trigger_value: 'abc' }), TZ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['bgColor', 'heading', 'triggerValue']);
  });

  it('requires a heading within its limit, and bounds the text', () => {
    expect(errorsOf({ heading: '   ' }).heading).toMatch(/heading/i);
    expect(errorsOf({ heading: 'x'.repeat(HEADING_MAX + 1) }).heading).toContain(String(HEADING_MAX));
    expect(errorsOf({ heading: 'x'.repeat(HEADING_MAX) }).heading).toBeUndefined();
    expect(errorsOf({ body: 'x'.repeat(BODY_MAX + 1) }).body).toContain(String(BODY_MAX));
  });

  describe('link: relative or http(s) only', () => {
    const promo = (button_href: string) => errorsOf({ type: 'promo', button_label: 'Shop', button_href });
    it.each(['/sale', '/categories/sale?x=1', 'https://example.com/a', 'http://example.com'])('accepts %s', (href) => {
      expect(promo(href).buttonHref).toBeUndefined();
    });
    it.each(['javascript:alert(1)', 'data:text/html,hi', '//evil.example', 'ftp://example.com', 'sale', '/a b', 'https://', '/a\\b'])(
      'rejects %s',
      (href) => {
        expect(promo(href).buttonHref).toBeTruthy();
      },
    );
    it('needs a link and a label for a promo', () => {
      expect(promo('').buttonHref).toBeTruthy();
      expect(errorsOf({ type: 'promo', button_label: '', button_href: '/sale' }).buttonLabel).toBeTruthy();
    });
    it('does not check, and drops, a link on a type that has no button', () => {
      const r = validatePopupForm(base({ type: 'newsletter', button_href: 'javascript:alert(1)', button_label: 'Join' }), TZ);
      expect(r.ok).toBe(true);
      if (r.ok) expect(r.value).toMatchObject({ buttonHref: '', buttonLabel: 'Join' });
      const a = validatePopupForm(base({ type: 'announcement', button_label: 'X', button_href: '/x', success_message: 'y' }), TZ);
      expect(a.ok && a.value).toMatchObject({ buttonLabel: '', buttonHref: '', successMessage: '' });
    });
  });

  describe('colours: #RRGGBB', () => {
    it.each(['#fff', 'ffffff', '#ggg000', '#12345', '#1234567', ''])('rejects %j', (c) => {
      expect(errorsOf({ bg_color: c }).bgColor).toBeTruthy();
      expect(errorsOf({ text_color: c }).textColor).toBeTruthy();
    });
    it('accepts upper and lower case', () => {
      expect(errorsOf({ bg_color: '#AbCdEf', text_color: '#000000' })).toEqual({});
    });
  });

  describe('schedule', () => {
    it('stores wall-clock time in the store zone as UTC', () => {
      const r = validatePopupForm(base({ starts_at: '2026-12-01T09:00', ends_at: '2026-12-05T18:30' }), TZ);
      expect(r.ok && r.value).toMatchObject({ startsAt: '2026-12-01T14:00:00.000Z', endsAt: '2026-12-05T23:30:00.000Z' });
    });
    it('needs the end to be after the start', () => {
      expect(errorsOf({ starts_at: '2026-12-05T09:00', ends_at: '2026-12-05T09:00' }).endsAt).toMatch(/after the start/);
      expect(errorsOf({ starts_at: '2026-12-05T09:00', ends_at: '2026-12-01T09:00' }).endsAt).toMatch(/after the start/);
      expect(errorsOf({ starts_at: '2026-12-01T09:00', ends_at: '2026-12-05T09:00' }).endsAt).toBeUndefined();
    });
    it('accepts one open side and refuses a date that does not exist', () => {
      expect(errorsOf({ ends_at: '2026-12-05T09:00' })).toEqual({});
      expect(errorsOf({ starts_at: '2026-02-30T09:00' }).startsAt).toBeTruthy();
    });
  });

  describe('trigger', () => {
    it.each([['time', '0', true], ['time', '60', true], ['time', '61', false], ['time', '-1', false], ['time', '2.5', false],
      ['scroll', '10', true], ['scroll', '90', true], ['scroll', '9', false], ['scroll', '91', false],
      ['exit', '0', true], ['exit', '60', true], ['exit', '61', false]] as const)('%s trigger with %s -> valid %s', (type, value, ok) => {
      expect(errorsOf({ trigger_type: type, trigger_value: value }).triggerValue === undefined).toBe(ok);
    });
    it('refuses an unknown trigger', () => {
      expect(errorsOf({ trigger_type: 'hover' }).triggerType).toBeTruthy();
    });
  });

  describe('frequency', () => {
    it('checks the days only for "every N days"', () => {
      expect(errorsOf({ frequency_type: 'days', frequency_days: '0' }).frequencyDays).toBeTruthy();
      expect(errorsOf({ frequency_type: 'days', frequency_days: '366' }).frequencyDays).toBeTruthy();
      expect(errorsOf({ frequency_type: 'days', frequency_days: '30' }).frequencyDays).toBeUndefined();
      expect(errorsOf({ frequency_type: 'once', frequency_days: 'garbage' })).toEqual({});
    });
    it('refuses an unknown frequency', () => {
      expect(errorsOf({ frequency_type: 'hourly' }).frequencyType).toBeTruthy();
    });
  });

  describe('pages', () => {
    it('needs at least one path in "chosen pages" and keeps them normalized', () => {
      expect(errorsOf({ pages_mode: 'paths', paths: '' }).paths).toBeTruthy();
      const r = validatePopupForm(base({ pages_mode: 'paths', paths: '/products/mug/\n/pages/about\n/products/MUG' }), TZ);
      expect(r.ok && r.value.paths).toEqual(['/products/mug', '/pages/about']);
    });
    it('ignores the paths unless they are chosen', () => {
      const r = validatePopupForm(base({ pages_mode: 'home', paths: 'junk' }), TZ);
      expect(r.ok && r.value.paths).toEqual([]);
    });
    it.each(['/cart', '/checkout', '/account/orders', '/app/popups', '/pay/abc', '/order/xyz'])('refuses %s: popups never show there', (p) => {
      expect(errorsOf({ pages_mode: 'paths', paths: p }).paths).toMatch(/never/);
    });
    it.each(['products/mug', 'https://shop.example/products', '/a?b=1', '/a#x', '//x'])('refuses %s', (p) => {
      expect(errorsOf({ pages_mode: 'paths', paths: p }).paths).toBeTruthy();
    });
  });

  it('survives a round trip through the form fields', () => {
    const r = validatePopupForm(
      base({ type: 'promo', button_label: 'Shop', button_href: '/sale', trigger_type: 'scroll', trigger_value: '40', frequency_type: 'days',
        frequency_days: '3', pages_mode: 'paths', paths: '/a\n/b', starts_at: '2026-12-01T09:00', layout: 'slide_in', enabled: '' }),
      TZ,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const again = validatePopupForm(popupToFormValues(r.value, TZ), TZ);
    expect(again.ok && again.value).toEqual(r.value);
  });
});

describe('popupContentHash', () => {
  const p = { ...DEFAULT_POPUP, heading: 'Hi', body: 'There' };
  it('changes with the words, picture and link', () => {
    const h = popupContentHash(p);
    for (const edit of [{ heading: 'Hello' }, { body: 'You' }, { imageKey: 'media/x.png' }, { buttonLabel: 'Go' }, { buttonHref: '/x' }, { successMessage: 'ok' }, { type: 'promo' as const }]) {
      expect(popupContentHash({ ...p, ...edit })).not.toBe(h);
    }
  });
  it('does not change with colours, timing, pages or layout, so those edits do not bring a closed popup back', () => {
    const h = popupContentHash(p);
    expect(popupContentHash({ ...p, bgColor: '#000000', triggerValue: 30, frequencyType: 'once', pagesMode: 'home', layout: 'slide_in', startsAt: '2026-12-01T00:00:00.000Z' } as typeof p)).toBe(h);
  });
});

describe('rowToPopup', () => {
  const row: PopupRow = {
    id: 1, public_id: 'pop_aaaaaaaaaa', enabled: 1, position: 2, type: 'promo', heading: 'H', body: '', image_key: null, button_label: 'Go',
    button_href: 'javascript:alert(1)', success_message: '', trigger_type: 'exit', trigger_value: 9, frequency_type: 'days', frequency_days: 3,
    pages_mode: 'paths', pages_paths: '/a\n/b', starts_at: null, ends_at: '2026-12-05T23:30:00.000Z', layout: 'slide_in', bg_color: 'nope',
    text_color: '#ABCDEF', created_at: '2026-12-01 10:00:00', updated_at: '2026-12-01 10:00:00', image_width: 800, image_height: 600,
  };
  it('maps the columns and drops what could not have been saved', () => {
    expect(rowToPopup(row)).toMatchObject({
      publicId: 'pop_aaaaaaaaaa', enabled: true, imageKey: '', paths: ['/a', '/b'], startsAt: '', endsAt: '2026-12-05T23:30:00.000Z',
      buttonHref: '', bgColor: '#ffffff', textColor: '#abcdef', imageWidth: 800, imageHeight: 600,
    });
  });
});

describe('email', () => {
  it.each(['a@b.co', 'first.last+tag@sub.example.com', "o'neil@example.org", 'x@xn--bcher-kva.example'])('accepts %s', (e) => {
    expect(isValidEmail(normalizeEmail(e))).toBe(true);
  });
  it.each(['', 'plain', 'a@b', '@b.co', 'a@.co', 'a b@c.co', 'a@b..co', '.a@b.co', 'a.@b.co', 'a..b@c.co', 'a@b.c o', `${'x'.repeat(65)}@b.co`, `a@${'x'.repeat(250)}.co`])(
    'rejects %j',
    (e) => {
      expect(isValidEmail(normalizeEmail(e))).toBe(false);
    },
  );
  it('trims and lower-cases so one address has one form', () => {
    expect(normalizeEmail('  Ann@Example.COM ')).toBe('ann@example.com');
  });
});

describe('paths', () => {
  it('normalizes', () => {
    expect(normalizePath('/products/mug/?a=1#x')).toBe('/products/mug');
    expect(normalizePath('')).toBe('/');
    expect(normalizePath('//a//b/')).toBe('/a/b');
  });
  it('knows the pages popups never use, whatever case and depth', () => {
    for (const p of ['/cart', '/Cart/', '/checkout', '/account', '/account/orders', '/app', '/app/popups', '/pay/otk_x', '/order/abc', '/api/popups/x/signup']) {
      expect(isExcludedPath(p), p).toBe(true);
    }
    for (const p of ['/', '/products/cart-charm', '/pages/accounting', '/categories/apparel', '/search']) expect(isExcludedPath(p), p).toBe(false);
  });
  it('parsePaths drops blanks and duplicates', () => {
    expect(parsePaths('\n/a\n\n/A/\n/b\n')).toEqual({ ok: true, paths: ['/a', '/b'] });
  });
  it('parsePaths caps the list', () => {
    const many = Array.from({ length: 21 }, (_, i) => `/p${i}`).join('\n');
    expect(parsePaths(many).ok).toBe(false);
  });
});

describe('csv', () => {
  it('quotes only when it has to', () => {
    expect(csvField('a@b.co')).toBe('a@b.co');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });
  it('defuses spreadsheet formulas', () => {
    for (const bad of ['=cmd@x.co', '+1@x.co', '-1@x.co', '@x', '\tx']) expect(csvField(bad).replace(/^"/, '')).toMatch(/^'/);
  });
  it('writes a header and one CRLF line per row, with ISO dates', () => {
    expect(signupsCsv([{ email: 'a@b.co', createdAt: '2026-12-01 10:30:00' }])).toBe('Email,Signed up (UTC)\r\na@b.co,2026-12-01T10:30:00Z\r\n');
    expect(signupsCsv([])).toBe('Email,Signed up (UTC)\r\n');
  });
});

describe('list summaries', () => {
  const now = new Date('2026-12-02T00:00:00Z');
  it('says what shoppers get right now', () => {
    expect(popupStatus({ enabled: false, startsAt: '', endsAt: '' }, now).label).toBe('Off');
    expect(popupStatus({ enabled: true, startsAt: '2026-12-03T00:00:00Z', endsAt: '' }, now).label).toBe('Scheduled');
    expect(popupStatus({ enabled: true, startsAt: '', endsAt: '2026-12-01T00:00:00Z' }, now).label).toBe('Ended');
    expect(popupStatus({ enabled: true, startsAt: '', endsAt: '' }, now)).toEqual({ label: 'Live', tone: 'live' });
  });
  it('describes trigger, frequency and pages', () => {
    expect(triggerSummary({ triggerType: 'time', triggerValue: 0 })).toBe('Right away');
    expect(triggerSummary({ triggerType: 'scroll', triggerValue: 40 })).toBe('At 40% scroll');
    expect(triggerSummary({ triggerType: 'exit', triggerValue: 8 })).toContain('Exit intent');
    expect(frequencySummary({ frequencyType: 'days', frequencyDays: 7 })).toBe('Once every 7 days');
    expect(pagesSummary({ pagesMode: 'paths', paths: ['/a', '/b'] })).toBe('2 pages');
  });
});
