/**
 * WCAG contrast for the announcement bar's colour pickers. Pure, so the admin page's client script and the tests use
 * the very same function.
 */
export const MIN_CONTRAST = 4.5;

const HEX6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

function channel(v: number): number {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number | null {
  const m = HEX6.exec(hex);
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => channel(parseInt(h, 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 1..21, or NaN when either side is not a #RRGGBB colour. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  if (la === null || lb === null) return Number.NaN;
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** A warning for the form, or null when the pair is fine (or not yet a complete colour). Never blocks saving. */
export function contrastWarning(background: string, text: string): string | null {
  const ratio = contrastRatio(background, text);
  if (Number.isNaN(ratio) || ratio >= MIN_CONTRAST) return null;
  return `Contrast is ${ratio.toFixed(1)}:1, below the recommended 4.5:1. The message may be hard to read.`;
}
