import { describe, expect, it } from 'vitest';
import type { AstroCookies } from 'astro';
import { FIELD_RULES, WORDING_FIELDS, parseWording, type WordingValues } from './wording';
import { stashEmailDraft, takeEmailDraft } from './wordingDraft';

/** A cookie jar that stores what a browser would: URI-encoded, so the size measured is the real one. */
function fakeCookies() {
  const jar = new Map<string, string>();
  const cookies = {
    set: (name: string, value: string) => void jar.set(name, encodeURIComponent(value)),
    get: (name: string) => (jar.has(name) ? { value: decodeURIComponent(jar.get(name)!) } : undefined),
    delete: (name: string) => void jar.delete(name),
  };
  return { cookies: cookies as unknown as AstroCookies, jar };
}

const values: WordingValues = {
  subject: 'Typed {{store_name}}',
  heading: 'Typed heading',
  intro: 'Line 1\nLine 2',
  buttonLabel: 'Go',
  footerNote: 'Footer & "quotes" <3',
};

describe('the draft kept across a refused save', () => {
  it('is stashed once, read once, and cleared', () => {
    const { cookies, jar } = fakeCookies();
    const errors = { subject: 'Subject can be up to 150 characters. This is 151.' };
    stashEmailDraft(cookies, { kind: 'order_shipped', values, errors });
    expect(jar.size).toBe(1);
    expect(takeEmailDraft(cookies)).toEqual({ kind: 'order_shipped', values, errors });
    expect(jar.size).toBe(0);
    expect(takeEmailDraft(cookies)).toBeNull();
  });

  it('keeps which email it was for', () => {
    const { cookies } = fakeCookies();
    stashEmailDraft(cookies, { kind: 'refund_partial', values, errors: {} });
    expect(takeEmailDraft(cookies)?.kind).toBe('refund_partial');
  });

  it('fits in a browser cookie when every part is at its limit and refused', () => {
    const { cookies, jar } = fakeCookies();
    const long = Object.fromEntries(WORDING_FIELDS.map((field) => [field, '<>"&\n'.repeat(FIELD_RULES[field].max)])) as WordingValues;
    const errors = Object.fromEntries(WORDING_FIELDS.map((field) => [field, 'e'.repeat(500)]));
    stashEmailDraft(cookies, { kind: 'order_confirmation', values: long, errors });
    expect(jar.get('email_draft')!.length).toBeLessThanOrEqual(3200);
    const back = takeEmailDraft(cookies)!;
    expect(back.kind).toBe('order_confirmation');
    for (const field of WORDING_FIELDS) {
      // What survives is the start of what was typed.
      expect(long[field].startsWith(back.values[field]), field).toBe(true);
      expect(back.errors[field]).toHaveLength(240);
    }
  });

  it('keeps the start of an over-long part so the owner can see what was refused', () => {
    const { cookies } = fakeCookies();
    const typed = parseWording({ intro: 'x'.repeat(FIELD_RULES.intro.max + 50) });
    expect(typed.ok).toBe(false);
    if (!typed.ok) {
      stashEmailDraft(cookies, { kind: 'order_shipped', values: typed.values, errors: typed.errors });
      const back = takeEmailDraft(cookies)!;
      expect(back.values.intro.length).toBeGreaterThan(100);
      expect(back.errors.intro).toContain('600');
    }
  });

  it('treats a malformed cookie, or one for an email that does not exist, as no draft', () => {
    for (const raw of ['{not json', JSON.stringify({ k: 'retired_email', v: {}, e: {} }), JSON.stringify({ v: {}, e: {} }), '[]']) {
      const { cookies, jar } = fakeCookies();
      jar.set('email_draft', encodeURIComponent(raw));
      expect(takeEmailDraft(cookies), raw).toBeNull();
      expect(jar.size, 'cleared even when unusable').toBe(0);
    }
  });

  it('reads only strings, so a hand-made cookie cannot put anything else in a form', () => {
    const { cookies, jar } = fakeCookies();
    jar.set('email_draft', encodeURIComponent(JSON.stringify({ k: 'order_shipped', v: { subject: 5, heading: { a: 1 }, intro: 'ok' }, e: { subject: 7 } })));
    expect(takeEmailDraft(cookies)).toEqual({
      kind: 'order_shipped',
      values: { subject: '', heading: '', intro: 'ok', buttonLabel: '', footerNote: '' },
      errors: {},
    });
  });
});
