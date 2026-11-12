/** WCAG contrast ratio for two #rrggbb colours, or null when either is not a colour. */
export function contrastRatio(a: string, b: string): number | null {
  if (!/^#[0-9a-fA-F]{6}$/.test(a) || !/^#[0-9a-fA-F]{6}$/.test(b)) return null;
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    const channel = (shift: number) => {
      const s = ((n >> shift) & 255) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
  };
  const hi = Math.max(lum(a), lum(b));
  const lo = Math.min(lum(a), lum(b));
  return (hi + 0.05) / (lo + 0.05);
}
