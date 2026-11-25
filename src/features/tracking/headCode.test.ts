import { describe, it, expect } from 'vitest';
import { HEAD_CODE_MAX, shouldPrintHeadCode, validateHeadCode } from './headCode';

const TOO_LONG = 'Head code is too long (max 20000 characters).';
const BAD_TAGS = 'Head code must not contain <html>, <head>, </head> or <body> tags.';

describe('validateHeadCode', () => {
  it("accepts '' as off", () => {
    expect(validateHeadCode('')).toEqual({ ok: true, value: '' });
    expect(validateHeadCode('   \n ')).toEqual({ ok: true, value: '' });
    expect(shouldPrintHeadCode({ headCode: '', preview: false })).toBe(false);
  });

  it('accepts exactly 20000 characters and refuses 20001', () => {
    expect(HEAD_CODE_MAX).toBe(20000);
    expect(validateHeadCode('a'.repeat(20000))).toEqual({ ok: true, value: 'a'.repeat(20000) });
    expect(validateHeadCode('a'.repeat(20001))).toEqual({ ok: false, error: TOO_LONG });
  });

  it('refuses document-structure tags, case-insensitive', () => {
    expect(validateHeadCode('<HEAD>')).toEqual({ ok: false, error: BAD_TAGS });
    expect(validateHeadCode('<body class=x>')).toEqual({ ok: false, error: BAD_TAGS });
  });

  it('accepts a real GA4 snippet', () => {
    const ga4 =
      '<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST123"></script>' +
      "<script>window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config','G-TEST123');</script>";
    expect(validateHeadCode(`  ${ga4}\n`)).toEqual({ ok: true, value: ga4 });
  });
});

describe('shouldPrintHeadCode', () => {
  it('prints only real storefront views with code set', () => {
    expect(shouldPrintHeadCode({ headCode: '<script></script>', preview: false })).toBe(true);
    expect(shouldPrintHeadCode({ headCode: '<script></script>', preview: true })).toBe(false);
    expect(shouldPrintHeadCode({ headCode: '', preview: false })).toBe(false);
  });
});
