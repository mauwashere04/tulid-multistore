import { describe, expect, it } from 'vitest';
import { isEditorMessage, isPreviewMessage, sameOrigin } from './bridge';

describe('preview bridge protocol', () => {
  it('accepts a render message with markup and variables', () => {
    expect(isEditorMessage({ type: 've:render', html: '<p>hi</p>', varsCss: ':root{--color-brand:#112233}' })).toBe(true);
    expect(isEditorMessage({ type: 've:render', html: '', varsCss: '' })).toBe(true);
  });

  it('refuses a render message with variables that could close the style element', () => {
    expect(isEditorMessage({ type: 've:render', html: '', varsCss: '</style><script>x</script>' })).toBe(false);
    expect(isEditorMessage({ type: 've:render', html: 1, varsCss: '' })).toBe(false);
    expect(isEditorMessage({ type: 've:render', html: 'x'.repeat(2_000_001), varsCss: '' })).toBe(false);
  });

  it('accepts a highlight for a well-formed section id or null', () => {
    expect(isEditorMessage({ type: 've:highlight', id: 's_a1b2c3' })).toBe(true);
    expect(isEditorMessage({ type: 've:highlight', id: null, scroll: false })).toBe(true);
    expect(isEditorMessage({ type: 've:highlight', id: 'a"] , body{x', scroll: true })).toBe(false);
    expect(isEditorMessage({ type: 've:highlight', id: 's_a1b2c3', scroll: 'yes' })).toBe(false);
  });

  it('refuses anything that is not an editor message', () => {
    for (const value of [null, undefined, 'x', 3, {}, { type: 've:select', id: 's_a1b2c3' }, { type: 'other' }]) {
      expect(isEditorMessage(value)).toBe(false);
    }
  });

  it('accepts preview messages: ready, and select with a well-formed id', () => {
    expect(isPreviewMessage({ type: 've:ready' })).toBe(true);
    expect(isPreviewMessage({ type: 've:select', id: 's_a1b2c3' })).toBe(true);
    expect(isPreviewMessage({ type: 've:select', id: '' })).toBe(false);
    expect(isPreviewMessage({ type: 've:select', id: 'bad id' })).toBe(false);
    expect(isPreviewMessage({ type: 've:render', html: '', varsCss: '' })).toBe(false);
    expect(isPreviewMessage(null)).toBe(false);
  });

  it('trusts only the page\'s own origin', () => {
    expect(sameOrigin('https://shop.example', 'https://shop.example')).toBe(true);
    expect(sameOrigin('https://evil.example', 'https://shop.example')).toBe(false);
    expect(sameOrigin('http://shop.example', 'https://shop.example')).toBe(false);
    expect(sameOrigin('null', 'null')).toBe(false);
    expect(sameOrigin('', '')).toBe(false);
  });
});
