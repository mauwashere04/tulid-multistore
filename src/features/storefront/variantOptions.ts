/**
 * Multi-option variants (e.g. Color × Size) without a schema change.
 *
 * A product's `variant_label` holds the option names joined by OPTION_SEPARATOR
 * ("Color / Size") and each variant's label holds its values in the same order
 * ("Black / 120cm"). The Shopify import writes this shape and owners can type it.
 *
 * Pure and DOM-free: the server builds the picker from it and the product
 * page's client script reuses the same functions, so the two never disagree.
 * Anything that does not split cleanly returns null and the storefront keeps
 * the plain one-list-of-labels selector.
 */

export const OPTION_SEPARATOR = ' / ';

export interface OptionVariant {
  id: string;
  values: string[];
  soldOut: boolean;
}

export interface OptionAxes {
  names: string[];
  /** values[i] = distinct values of option i, in the variants' own order. */
  values: string[][];
  variants: OptionVariant[];
}

function splitParts(label: string): string[] {
  return label.split(OPTION_SEPARATOR).map((part) => part.trim());
}

/**
 * Builds axes from already-split values. Null when the shape is not a clean
 * grid of options: fewer than two names, no variants, a variant with the wrong
 * number of parts or an empty part, or two variants with the same values.
 */
export function axesFromValues(names: string[], variants: OptionVariant[]): OptionAxes | null {
  if (names.length < 2 || variants.length === 0) return null;
  if (names.some((name) => name === '')) return null;

  const seen = new Set<string>();
  for (const variant of variants) {
    if (variant.values.length !== names.length) return null;
    if (variant.values.some((value) => value === '')) return null;
    const key = JSON.stringify(variant.values);
    if (seen.has(key)) return null;
    seen.add(key);
  }

  const values = names.map((_, axis) => {
    const distinct: string[] = [];
    for (const variant of variants) {
      const value = variant.values[axis];
      if (value !== undefined && !distinct.includes(value)) distinct.push(value);
    }
    return distinct;
  });

  return { names, values, variants };
}

/** Splits the stored labels into option axes, or null to keep today's list. */
export function buildOptionAxes(
  variantLabel: string | null,
  variants: Array<{ id: string; label: string; soldOut: boolean }>,
): OptionAxes | null {
  if (variantLabel === null || variantLabel.trim() === '') return null;
  return axesFromValues(
    splitParts(variantLabel),
    variants.map((variant) => ({
      id: variant.id,
      values: splitParts(variant.label),
      soldOut: variant.soldOut,
    })),
  );
}

function matchesExcept(variant: OptionVariant, selection: string[], skipAxis: number): boolean {
  return variant.values.every((value, axis) => axis === skipAxis || value === selection[axis]);
}

/**
 * True when an in-stock variant has `value` at `axis` and matches the current
 * selection on every other axis — i.e. picking it would land on something buyable.
 */
export function isValueAvailable(
  axes: OptionAxes,
  selection: string[],
  axis: number,
  value: string,
): boolean {
  return axes.variants.some(
    (variant) =>
      !variant.soldOut && variant.values[axis] === value && matchesExcept(variant, selection, axis),
  );
}

/**
 * The variant a selection lands on after option `changedAxis` changed.
 * Exact in-stock match first; otherwise the value just picked wins and the
 * other options move to the first in-stock variant that has it; otherwise the
 * first variant with that value even if sold out (so the shopper sees it is
 * sold out); null when no variant has the value at all.
 */
export function resolveSelection(
  axes: OptionAxes,
  selection: string[],
  changedAxis: number,
): string | null {
  const exact = axes.variants.find(
    (variant) => !variant.soldOut && matchesExcept(variant, selection, -1),
  );
  if (exact) return exact.id;

  const picked = selection[changedAxis];
  const inStock = axes.variants.find(
    (variant) => !variant.soldOut && variant.values[changedAxis] === picked,
  );
  if (inStock) return inStock.id;

  const any = axes.variants.find((variant) => variant.values[changedAxis] === picked);
  return any ? any.id : null;
}
