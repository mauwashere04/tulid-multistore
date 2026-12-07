import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEPLOY_NOTE, DEVELOPER_CUSTOM_DOMAIN, DEVELOPER_ROUTE, HOW_TO_ENABLE, PRICING_AS_OF } from './guides';
import { parseInline, plainText, sentences } from './inline';

describe('guide inline markers', () => {
  it('parses code before bold, including a star slash star', () => {
    expect(parseInline('keep `*/*` literal')).toEqual([
      { kind: 'text', value: 'keep ' },
      { kind: 'code', value: '*/*' },
      { kind: 'text', value: ' literal' },
    ]);
    expect(plainText('keep `*/*` literal')).toBe('keep */* literal');
    expect(parseInline('Set **Route** to `/*` now')).toEqual([
      { kind: 'text', value: 'Set ' },
      { kind: 'bold', value: 'Route' },
      { kind: 'text', value: ' to ' },
      { kind: 'code', value: '/*' },
      { kind: 'text', value: ' now' },
    ]);
    expect(plainText('Open **Settings**, then `storepier`.')).toBe('Open Settings, then storepier.');
  });

  it('matches docs/custom-domains.md without the markers', () => {
    const doc = readFileSync(new URL('../../../docs/custom-domains.md', import.meta.url), 'utf8');
    const lines = new Set(doc.split(/\r?\n/));
    for (const group of [DEVELOPER_CUSTOM_DOMAIN, DEVELOPER_ROUTE, HOW_TO_ENABLE]) {
      group.forEach((step, index) => {
        expect(lines.has(`${index + 1}. ${plainText(step)}`)).toBe(true);
      });
    }
    expect(lines.has(plainText(DEPLOY_NOTE))).toBe(true);
    expect(lines.has(plainText(PRICING_AS_OF))).toBe(true);
    expect(sentences(PRICING_AS_OF).join(' ')).toBe(PRICING_AS_OF);
  });
});
