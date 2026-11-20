import { describe, expect, it } from 'vitest';
import {
  EMAIL_KINDS,
  EMAIL_SPECS,
  EMPTY_WORDING,
  FIELD_RULES,
  FORM_FIELDS,
  WORDING_FIELDS,
  customerNameOf,
  isEmailKind,
  isWordingField,
  parseWording,
  previewWording,
  renderTemplate,
  resolveWording,
  sampleTags,
  sanitizeWording,
  wordingHtml,
  type EmailKind,
} from './wording';

const TAGS = { store_name: 'Acme', order_number: '1042', customer_name: 'Alex Rivera', tracking_number: '' };

describe('renderTemplate (merge tags)', () => {
  it('replaces a tag with its value', () => {
    expect(renderTemplate('Order #{{order_number}} from {{store_name}}', TAGS)).toBe('Order #1042 from Acme');
  });

  it('ignores spaces inside the braces and the case of the name', () => {
    expect(renderTemplate('{{ order_number }} {{ORDER_NUMBER}} {{Store_Name}}', TAGS)).toBe('1042 1042 Acme');
  });

  it('leaves a tag the email does not have exactly as typed, never an error', () => {
    expect(renderTemplate('Hi {{first_name}}, {{unknown}} and {{ }} and {{a-b}}', TAGS)).toBe('Hi {{first_name}}, {{unknown}} and {{ }} and {{a-b}}');
  });

  it('does not treat names from the object prototype as tags', () => {
    expect(renderTemplate('{{constructor}} {{__proto__}} {{toString}} {{hasOwnProperty}}', {})).toBe(
      '{{constructor}} {{__proto__}} {{toString}} {{hasOwnProperty}}',
    );
  });

  it('replaces a known tag that has no value with nothing', () => {
    expect(renderTemplate('Tracking: {{tracking_number}}.', TAGS)).toBe('Tracking: .');
  });

  it('reads one pass only: a value that looks like a tag is not expanded', () => {
    expect(renderTemplate('{{customer_name}}', { customer_name: '{{store_name}}', store_name: 'Acme' })).toBe('{{store_name}}');
  });

  it('leaves single braces and half tags alone', () => {
    expect(renderTemplate('{order_number} {{order_number} {order_number}}', TAGS)).toBe('{order_number} {{order_number} {order_number}}');
  });
});

describe('sanitizeWording (plain text with line breaks only)', () => {
  it('removes tags and keeps their text', () => {
    expect(sanitizeWording('subject', 'Hello <b>world</b> <a href="https://x.example">link</a>')).toBe('Hello world link');
    expect(sanitizeWording('heading', '<img src=x onerror=alert(1)>Hi')).toBe('Hi');
  });

  it('removes a script or style element together with its content, closed or not', () => {
    expect(sanitizeWording('heading', '<script>alert(1)</script>Thanks')).toBe('Thanks');
    expect(sanitizeWording('heading', '<STYLE>p{color:red}</STYLE>Thanks')).toBe('Thanks');
    expect(sanitizeWording('heading', 'Thanks <script>alert(1)')).toBe('Thanks');
  });

  it('removes comments and declarations', () => {
    expect(sanitizeWording('intro', 'a<!-- hidden -->b<!DOCTYPE html><?xml x?>c')).toBe('abc');
  });

  it('keeps a "<" that is not a tag, and merge tags', () => {
    expect(sanitizeWording('intro', '1 < 2 and <3 and a>b')).toBe('1 < 2 and <3 and a>b');
    expect(sanitizeWording('subject', 'Hi {{customer_name}} <b>x</b>')).toBe('Hi {{customer_name}} x');
  });

  it('makes a single-line field one line', () => {
    expect(sanitizeWording('subject', '  Line one\n\nLine   two\r\nthree\ttab ')).toBe('Line one Line two three tab');
    expect(sanitizeWording('buttonLabel', 'View\nyour   order')).toBe('View your order');
  });

  it('keeps the line breaks of the intro and the note, up to one blank line', () => {
    expect(sanitizeWording('intro', 'One  \n\n\n\nTwo \n  Three')).toBe('One\n\nTwo\nThree');
    expect(sanitizeWording('footerNote', '\n\nFirst\r\nSecond\n')).toBe('First\nSecond');
  });

  it('removes control characters', () => {
    expect(sanitizeWording('subject', 'a\u0000b\u0007c\u007fd')).toBe('abcd');
  });

  it('is stable: cleaning clean text changes nothing', () => {
    for (const field of WORDING_FIELDS) {
      const once = sanitizeWording(field, 'A <b>bold</b> line\n\n\nand {{store_name}} <3');
      expect(sanitizeWording(field, once), field).toBe(once);
    }
  });

  it('is empty for nothing, whitespace or markup alone', () => {
    expect(sanitizeWording('subject', '')).toBe('');
    expect(sanitizeWording('intro', ' \n\t ')).toBe('');
    expect(sanitizeWording('intro', '<p></p><br>')).toBe('');
  });
});

describe('parseWording', () => {
  it('accepts nothing: every part is optional', () => {
    expect(parseWording({})).toEqual({ ok: true, value: EMPTY_WORDING });
  });

  it('cleans every part', () => {
    const result = parseWording({ subject: ' <b>Hi</b> {{store_name}} ', intro: 'Line 1\n\n\n\nLine 2', buttonLabel: 'Go' });
    expect(result).toEqual({
      ok: true,
      value: { subject: 'Hi {{store_name}}', heading: '', intro: 'Line 1\n\nLine 2', buttonLabel: 'Go', footerNote: '' },
    });
  });

  it.each(WORDING_FIELDS)('allows %s up to its limit and refuses one more', (field) => {
    const { max, label } = FIELD_RULES[field];
    const only = (text: string): Partial<Record<(typeof WORDING_FIELDS)[number], string>> => {
      const input: Partial<Record<(typeof WORDING_FIELDS)[number], string>> = {};
      input[field] = text;
      return input;
    };
    expect(parseWording(only('a'.repeat(max))).ok).toBe(true);
    const result = parseWording(only('a'.repeat(max + 1)));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors[field]).toBe(`${label} can be up to ${max} characters. This is ${max + 1}.`);
      // What was typed comes back, so the form can show it again.
      expect(result.values[field]).toHaveLength(max + 1);
    }
  });

  it('counts the cleaned text, not the markup thrown away', () => {
    expect(parseWording({ heading: `${'<b>'.repeat(200)}Hi` })).toMatchObject({ ok: true, value: { heading: 'Hi' } });
  });

  it('reports every problem at once', () => {
    const result = parseWording({ subject: 'a'.repeat(200), heading: 'b'.repeat(200), intro: 'ok' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(Object.keys(result.errors).sort()).toEqual(['heading', 'subject']);
  });
});

describe('resolveWording (what an email is built with)', () => {
  it('is empty with no wording, for another email, or for empty parts', () => {
    expect(resolveWording(null, 'order_shipped', TAGS)).toEqual({});
    expect(resolveWording(undefined, 'order_shipped', TAGS)).toEqual({});
    expect(resolveWording({}, 'order_shipped', TAGS)).toEqual({});
    expect(resolveWording({ order_confirmation: { subject: 'Not for this one' } }, 'order_shipped', TAGS)).toEqual({});
    expect(resolveWording({ order_shipped: { subject: '', heading: '   ', intro: '\n' } }, 'order_shipped', TAGS)).toEqual({});
  });

  it('fills in the tags, and only for the parts that have a replacement', () => {
    const wording = { order_shipped: { subject: 'Order {{order_number}} is on its way, {{customer_name}}', buttonLabel: 'Track it' } };
    expect(resolveWording(wording, 'order_shipped', TAGS)).toEqual({
      subject: 'Order 1042 is on its way, Alex Rivera',
      buttonLabel: 'Track it',
    });
  });

  it('leaves a tag this email does not have as typed', () => {
    expect(resolveWording({ order_shipped: { heading: 'Hi {{first_name}} from {{store_name}}' } }, 'order_shipped', TAGS)).toEqual({
      heading: 'Hi {{first_name}} from Acme',
    });
  });

  it('cleans a row again, so one written another way still holds no markup', () => {
    const wording = { order_shipped: { subject: '<b>Hi</b> {{store_name}}<script>bad()</script>' } };
    expect(resolveWording(wording, 'order_shipped', TAGS)).toEqual({ subject: 'Hi Acme' });
  });

  it('keeps the line breaks of the intro and the note, and none in a subject', () => {
    const wording = { order_shipped: { intro: 'Line 1\nLine 2 {{store_name}}', subject: 'A\nB' } };
    expect(resolveWording(wording, 'order_shipped', TAGS)).toEqual({ intro: 'Line 1\nLine 2 Acme', subject: 'A B' });
  });

  it('puts a header-safe single line in the subject whatever a tag value holds', () => {
    const out = resolveWording({ order_shipped: { subject: 'Hi {{customer_name}}' } }, 'order_shipped', {
      customer_name: 'Alex\r\nBcc: attacker@example.com',
    });
    expect(out.subject).toBe('Hi Alex Bcc: attacker@example.com');
    expect(out.subject).not.toMatch(/[\r\n]/);
  });

  it('falls back (leaves the part out) when the replacement comes out empty', () => {
    expect(resolveWording({ order_shipped: { heading: '{{tracking_number}}' } }, 'order_shipped', TAGS)).toEqual({});
  });
});

describe('wordingHtml', () => {
  it('escapes everything and turns line breaks into <br>', () => {
    expect(wordingHtml('a <b> & "c" \'d\'\ne')).toBe('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;<br>e');
    expect(wordingHtml('<script>alert(1)</script>')).not.toContain('<script');
  });
});

describe('customerNameOf', () => {
  it('is the name on the shipping address, else "there"', () => {
    expect(customerNameOf({ ship_address: JSON.stringify({ name: ' Alex   Rivera ', line1: 'x' }) })).toBe('Alex Rivera');
    expect(customerNameOf({ ship_address: null })).toBe('there');
    expect(customerNameOf({ ship_address: '' })).toBe('there');
    expect(customerNameOf({ ship_address: 'not json' })).toBe('there');
    expect(customerNameOf({ ship_address: JSON.stringify({ line1: 'x' }) })).toBe('there');
    expect(customerNameOf({ ship_address: JSON.stringify({ name: 42 }) })).toBe('there');
    expect(customerNameOf({ ship_address: JSON.stringify({ name: '   ' }) })).toBe('there');
    expect(customerNameOf({ ship_address: 'null' })).toBe('there');
  });

  it('is cut to 80 characters and has no control characters', () => {
    expect(customerNameOf({ ship_address: JSON.stringify({ name: 'x'.repeat(200) }) })).toHaveLength(80);
    expect(customerNameOf({ ship_address: JSON.stringify({ name: 'A\u0000B\nC' }) })).toBe('AB C');
  });
});

describe('the catalog of emails', () => {
  it('lists every email once, under its own kind', () => {
    expect(Object.keys(EMAIL_SPECS).sort()).toEqual([...EMAIL_KINDS].sort());
    for (const kind of EMAIL_KINDS) expect(EMAIL_SPECS[kind].kind).toBe(kind);
    expect(EMAIL_KINDS).toHaveLength(6);
  });

  it('knows its own names', () => {
    expect(isEmailKind('order_shipped')).toBe(true);
    expect(isEmailKind('owner_notification')).toBe(false);
    expect(isEmailKind(undefined)).toBe(false);
    expect(isWordingField('buttonLabel')).toBe(true);
    expect(isWordingField('button_label')).toBe(false);
    expect(Object.values(FORM_FIELDS).sort()).toEqual(['button_label', 'footer_note', 'heading', 'intro', 'subject']);
  });

  it.each(EMAIL_KINDS)('%s: every part has a built-in text, and every tag in them is one the email has', (kind) => {
    const spec = EMAIL_SPECS[kind];
    const names = spec.tags.map((tag) => tag.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name, name).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(names).toContain('store_name');
    for (const field of WORDING_FIELDS) {
      expect(typeof spec.defaults[field], field).toBe('string');
      for (const match of spec.defaults[field].matchAll(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g)) {
        expect(names, `${kind}.${field} uses {{${match[1]}}}`).toContain(match[1]);
      }
    }
    // Every email has a subject and a heading of its own.
    expect(spec.defaults.subject).not.toBe('');
    expect(spec.defaults.heading).not.toBe('');
  });

  it('only offers the variables its email already has', () => {
    const names = (kind: EmailKind) => EMAIL_SPECS[kind].tags.map((tag) => tag.name);
    expect(names('customer_sign_in')).toEqual(['store_name', 'customer_email', 'expires_in']);
    expect(names('order_shipped')).toContain('tracking_number');
    expect(names('order_confirmation')).not.toContain('tracking_number');
    expect(names('refund_full')).toContain('refund_amount');
    expect(names('order_link_reissued')).not.toContain('refund_amount');
  });
});

describe('previewWording', () => {
  const spec = EMAIL_SPECS.order_confirmation;
  const tags = sampleTags(spec, 'Acme');

  it('shows the built-in text, with sample values, for parts left empty', () => {
    const preview = previewWording(spec, {}, tags);
    expect(preview.subject).toBe('Your Acme order #1042');
    expect(preview.heading).toBe('Thanks for your order');
    expect(preview.intro).toBe("Order #1042 is confirmed. We'll email you again when it ships.");
    expect(preview.buttonLabel).toBe('View your order');
    expect(preview.footerNote).toBe('Questions about this order? Just reply to this email.');
    expect(Object.values(preview.usesDefault).every(Boolean)).toBe(true);
  });

  it("shows the store's own text for the parts it has replaced", () => {
    const preview = previewWording(spec, { subject: 'Thanks {{customer_name}}! ({{order_total}})', footerNote: 'Line 1\nLine 2' }, tags);
    expect(preview.subject).toBe('Thanks Alex Rivera! ($48.00)');
    expect(preview.footerNote).toBe('Line 1\nLine 2');
    expect(preview.heading).toBe('Thanks for your order');
    expect(preview.usesDefault).toEqual({ subject: false, heading: true, intro: true, buttonLabel: true, footerNote: false });
  });

  it('uses the real store name for {{store_name}} and shows an unknown tag as typed', () => {
    expect(sampleTags(spec, 'Acme').store_name).toBe('Acme');
    expect(previewWording(spec, { heading: 'Hi {{nope}} from {{store_name}}' }, tags).heading).toBe('Hi {{nope}} from Acme');
  });

  it('has no footer for an email that has none of its own, until the store writes one', () => {
    const shipped = EMAIL_SPECS.order_shipped;
    const shippedTags = sampleTags(shipped, 'Acme');
    expect(previewWording(shipped, {}, shippedTags).footerNote).toBe('');
    expect(previewWording(shipped, { footerNote: 'Thanks!' }, shippedTags).footerNote).toBe('Thanks!');
  });
});
