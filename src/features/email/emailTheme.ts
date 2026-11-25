import type { ThemeManifest } from '../../themes/types';
import type { ThemeSettings } from '../theme/installs';
import { cssValue } from '../theme/vars';

export const EMAIL_SERIF = "Georgia, 'Times New Roman', serif";
export const EMAIL_SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
export const EMAIL_MONO = "Menlo, Consolas, 'Courier New', monospace";
export const MSO_SERIF = 'Georgia, serif';
export const MSO_SANS = 'Arial, sans-serif';
export const MSO_MONO = "'Courier New', monospace";
export const POWERED_BY = 'Powered by Storepier';
export const LOGO_WIDTH = 160;

export interface EmailTheme {
  brand: string;
  onBrand: string;
  heading: string;
  ink: string;
  link: string;
  paper: string;
  card: string;
  line: string;
  muted: string;
  headingFont: string;
  bodyFont: string;
  msoHeadingFont: string;
  msoBodyFont: string;
  buttonRadius: number;
  cardRadius: number;
  logo: { src: string; width: number; alt: string } | null;
  poweredBy: boolean;
}

export const DEFAULT_EMAIL_THEME: EmailTheme = {
  brand: '#111827',
  onBrand: '#ffffff',
  heading: '#111827',
  ink: '#1f2937',
  link: '#111827',
  paper: '#faf8f4',
  card: '#ffffff',
  line: '#e7e2d9',
  muted: '#6b7280',
  headingFont: EMAIL_SERIF,
  bodyFont: EMAIL_SANS,
  msoHeadingFont: MSO_SERIF,
  msoBodyFont: MSO_SANS,
  buttonRadius: 6,
  cardRadius: 8,
  logo: null,
  poweredBy: false,
};

const LOGO_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.-]{0,199}$/;
const LOGO_EXT = /\.(png|jpe?g|webp|gif)$/i;

function channel(value: number): number {
  const s = value / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** WCAG 2.x relative luminance for a #rrggbb colour. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG contrast ratio. Order does not matter. */
export function contrastRatio(a: string, b: string): number {
  const lighter = Math.max(luminance(a), luminance(b));
  const darker = Math.min(luminance(a), luminance(b));
  return (lighter + 0.05) / (darker + 0.05);
}

/** The email-safe stack for a theme font. The theme's own stack is never copied into the message. */
export function emailFontFor(stack: string | null): { stack: string; mso: string } {
  const family = stack?.split(',').pop()?.trim().toLowerCase() ?? '';
  if (family === 'serif') return { stack: EMAIL_SERIF, mso: MSO_SERIF };
  if (family === 'monospace') return { stack: EMAIL_MONO, mso: MSO_MONO };
  return { stack: EMAIL_SANS, mso: MSO_SANS };
}

/** An absolute http(s) logo URL, or null when the key or the result is not safe to put in an email. */
export function emailLogoUrl(key: string | null, origin: string, imageBaseUrl: string): string | null {
  if (!key || !LOGO_KEY.test(key) || key.split('/').includes('..') || !LOGO_EXT.test(key)) return null;
  const base = imageBaseUrl.trim().replace(/\/+$/, '');
  const root = origin.trim().replace(/\/+$/, '');
  const url = base ? `${base}/${key}` : `${root}/images/${key}`;
  if (!/^https?:\/\//.test(url) || /[\s"'<>]/.test(url)) return null;
  return url;
}

/** Free, a missing billing row, and a cancelled plan show the Storepier line. Starter and Growth do not. */
export function poweredByFor(row: { plan: string; status: string } | null): boolean {
  if (!row) return true;
  return row.plan === 'free' || row.status === 'cancelled';
}

function cssOf(manifest: Pick<ThemeManifest, 'settings_schema' | 'fonts'>, settings: ThemeSettings, id: string): string | null {
  const field = manifest.settings_schema.find((candidate) => candidate.id === id);
  if (!field) return null;
  const chosen = cssValue(field, settings[id], manifest);
  if (chosen !== null) return chosen;
  return field.default === null ? null : cssValue(field, field.default, manifest);
}

function colorOf(
  manifest: Pick<ThemeManifest, 'settings_schema' | 'fonts'>,
  settings: ThemeSettings,
  id: string,
  fallback: string,
): string {
  return cssOf(manifest, settings, id) ?? fallback;
}

/**
 * The store's theme, reduced to colours and fonts an inbox can render. A bad setting falls back to the
 * manifest default, then to the un-themed palette. Contrast rules keep text readable on a light card.
 */
export function resolveEmailTheme(input: {
  manifest: Pick<ThemeManifest, 'settings_schema' | 'fonts'>;
  settings: ThemeSettings;
  storeName: string;
  origin: string;
  imageBaseUrl: string;
  logoImageKey: string | null;
  plan: { plan: string; status: string } | null;
}): EmailTheme {
  const { manifest, settings } = input;
  const base = DEFAULT_EMAIL_THEME;
  const brand = colorOf(manifest, settings, 'color_brand', base.brand);
  const surface = colorOf(manifest, settings, 'color_surface', base.card);
  const rawInk = colorOf(manifest, settings, 'color_ink', base.ink);
  const accent = colorOf(manifest, settings, 'color_accent', base.link);
  const paper = colorOf(manifest, settings, 'color_paper', base.paper);
  const card = luminance(surface) < 0.4 ? '#ffffff' : surface;
  const ink = contrastRatio(rawInk, card) < 4.5 ? '#1f2937' : rawInk;
  const heading = contrastRatio(brand, card) >= 3 ? brand : ink;
  const link = contrastRatio(accent, card) >= 4.5 ? accent : contrastRatio(brand, card) >= 4.5 ? brand : ink;
  const muted = contrastRatio('#6b7280', card) >= 4.5 ? '#6b7280' : ink;
  const headingFont = emailFontFor(cssOf(manifest, settings, 'font_heading'));
  const bodyFont = emailFontFor(cssOf(manifest, settings, 'font_body'));
  const radiusCss = cssOf(manifest, settings, 'radius');
  const parsed = radiusCss === null ? null : Number.parseFloat(radiusCss);
  const radius = parsed === null || !Number.isFinite(parsed) ? null : Math.min(12, Math.max(0, parsed));
  const src = emailLogoUrl(input.logoImageKey, input.origin, input.imageBaseUrl);
  return {
    brand,
    onBrand: contrastRatio('#ffffff', brand) >= 4.5 ? '#ffffff' : '#111827',
    heading,
    ink,
    link,
    paper,
    card,
    line: '#e7e2d9',
    muted,
    headingFont: headingFont.stack,
    bodyFont: bodyFont.stack,
    msoHeadingFont: headingFont.mso,
    msoBodyFont: bodyFont.mso,
    buttonRadius: radius === null ? base.buttonRadius : radius,
    cardRadius: radius === null ? base.cardRadius : Math.min(12, radius + 2),
    logo: src ? { src, width: LOGO_WIDTH, alt: input.storeName } : null,
    poweredBy: poweredByFor(input.plan),
  };
}
