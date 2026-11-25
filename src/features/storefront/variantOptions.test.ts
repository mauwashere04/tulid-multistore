import { describe, it, expect } from 'vitest';
import { buildOptionAxes, isValueAvailable, resolveSelection, type OptionAxes } from './variantOptions';

const fixture = [
  { id: 'var_bs', label: 'Black / S', soldOut: false },
  { id: 'var_bm', label: 'Black / M', soldOut: false },
  { id: 'var_rs', label: 'Red / S', soldOut: true },
];

function axes(): OptionAxes {
  const built = buildOptionAxes('Color / Size', fixture);
  if (!built) throw new Error('fixture should split into axes');
  return built;
}

describe('buildOptionAxes', () => {
  it('splits names and distinct values in first-seen order', () => {
    const built = axes();
    expect(built.names).toEqual(['Color', 'Size']);
    expect(built.values).toEqual([
      ['Black', 'Red'],
      ['S', 'M'],
    ]);
  });

  it('is null for a single option', () => {
    expect(buildOptionAxes('Size', fixture)).toBeNull();
  });

  it('is null when a variant has fewer parts than the names', () => {
    expect(
      buildOptionAxes('Color / Size', [...fixture, { id: 'var_b', label: 'Black', soldOut: false }]),
    ).toBeNull();
  });

  it('is null when a label has an empty part', () => {
    expect(
      buildOptionAxes('Color / Size', [{ id: 'var_b', label: 'Black / ', soldOut: false }]),
    ).toBeNull();
  });

  it('is null for duplicate value combinations', () => {
    expect(
      buildOptionAxes('Color / Size', [
        { id: 'var_1', label: 'Black / S', soldOut: false },
        { id: 'var_2', label: 'Black / S', soldOut: false },
      ]),
    ).toBeNull();
  });

  it('is null with no variants', () => {
    expect(buildOptionAxes('Color / Size', [])).toBeNull();
  });

  it('is null when the variant label is null', () => {
    expect(buildOptionAxes(null, fixture)).toBeNull();
  });

  it('is null when a value itself contains the separator', () => {
    expect(
      buildOptionAxes('Color / Size', [{ id: 'var_n', label: 'Black / Navy / S', soldOut: false }]),
    ).toBeNull();
  });
});

describe('isValueAvailable', () => {
  it('is false for a value whose only match is sold out', () => {
    expect(isValueAvailable(axes(), ['Black', 'S'], 0, 'Red')).toBe(false);
  });

  it('is true for a value with an in-stock match on the other axes', () => {
    expect(isValueAvailable(axes(), ['Black', 'S'], 1, 'M')).toBe(true);
  });
});

describe('resolveSelection', () => {
  it('returns the exact in-stock match', () => {
    expect(resolveSelection(axes(), ['Black', 'M'], 1)).toBe('var_bm');
  });

  it('falls back to the sold-out variant when the picked value has no stock', () => {
    expect(resolveSelection(axes(), ['Red', 'M'], 0)).toBe('var_rs');
  });

  it('moves the other options to the first in-stock variant with the picked value', () => {
    expect(resolveSelection(axes(), ['Black', 'L'], 0)).toBe('var_bs');
  });

  it('is null when no variant has the picked value', () => {
    expect(resolveSelection(axes(), ['Green', 'S'], 0)).toBeNull();
  });
});
