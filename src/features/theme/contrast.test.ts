import { describe, expect, it } from 'vitest';
import { contrastRatio } from './contrast';

describe('contrastRatio', () => {
  it('matches the mock samples for white on ink and the link blue on white', () => {
    expect(contrastRatio('#ffffff', '#1c1c1a')).toBeCloseTo(17.1, 0);
    expect(contrastRatio('#1d4ed8', '#ffffff')).toBeCloseTo(6.7, 0);
  });

  it('rejects a value that is not a colour', () => {
    expect(contrastRatio('ink', '#ffffff')).toBeNull();
  });
});
