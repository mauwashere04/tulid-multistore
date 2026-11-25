/**
 * Shared chrome for transactional email.
 *
 * Email clients are not browsers: <style> blocks get stripped, flexbox/grid and
 * external CSS don't apply, and Outlook renders through Word. So everything here
 * is INLINE styles on table-based layout, which is the subset that renders
 * consistently. Rounded corners and max-width degrade gracefully (Outlook shows
 * square corners at full width) rather than breaking.
 *
 * With no theme, the message uses PALETTE (the default email theme). A passed EmailTheme
 * replaces the colours, fonts and radius, and adds the inbox-safe header chrome.
 */

import { DEFAULT_EMAIL_THEME, POWERED_BY, type EmailTheme } from './emailTheme';

export const PALETTE = {
  brand: DEFAULT_EMAIL_THEME.brand, // --color-brand: buttons, headings
  paper: DEFAULT_EMAIL_THEME.paper, // --color-paper: page background
  line: DEFAULT_EMAIL_THEME.line, // --color-line: borders + rules
  card: DEFAULT_EMAIL_THEME.card,
  text: DEFAULT_EMAIL_THEME.ink,
  muted: DEFAULT_EMAIL_THEME.muted,
} as const;

/** Serif for the store name (matches the storefront wordmark), system sans for body. */
const SERIF = DEFAULT_EMAIL_THEME.headingFont;
const SANS = DEFAULT_EMAIL_THEME.bodyFont;

export const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;';
      case '<': return '&lt;';
      case '>': return '&gt;';
      case '"': return '&quot;';
      default: return '&#39;';
    }
  });

/** A call-to-action button. Table-wrapped so Outlook honors the padding + fill. */
export function emailButton(href: string, label: string, theme?: EmailTheme): string {
  const brand = theme?.brand ?? PALETTE.brand;
  const radius = theme?.buttonRadius ?? 6;
  const font = theme?.bodyFont ?? SANS;
  const onBrand = theme?.onBrand ?? '#ffffff';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
    <tr><td bgcolor="${brand}" style="border-radius:${radius}px;">
      <a href="${href}" style="display:inline-block;padding:12px 26px;font-family:${font};font-size:14px;font-weight:600;color:${onBrand};text-decoration:none;">${escapeHtml(label)}</a>
    </td></tr>
  </table>`;
}

/** A muted label above a block of content (e.g. "Ship to"). */
export function emailLabel(text: string, theme?: EmailTheme): string {
  const font = theme?.bodyFont ?? SANS;
  const muted = theme?.muted ?? PALETTE.muted;
  return `<p style="margin:24px 0 6px;font-family:${font};font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${muted};">${escapeHtml(text)}</p>`;
}

export interface ShellOptions {
  storeName: string;
  /** Big line at the top of the card. */
  heading: string;
  /** Optional smaller line under the heading. */
  subheading?: string;
  /** Pre-built HTML for the card body. */
  body: string;
  /** Small print under the card. */
  footer?: string;
  /** Hidden preview line. No builder sets this yet. */
  preheader?: string;
}

/**
 * Wrap content in the branded shell: store wordmark, white card on paper, footer.
 * `body` is inserted as-is, so callers escape their own interpolations.
 */
export function emailShell(
  { storeName, heading, subheading, body, footer, preheader }: ShellOptions,
  theme?: EmailTheme,
): string {
  const paper = theme?.paper ?? PALETTE.paper;
  const bodyFont = theme?.bodyFont ?? SANS;
  const ink = theme?.ink ?? PALETTE.text;
  const headingFont = theme?.headingFont ?? SERIF;
  const headingColor = theme?.heading ?? PALETTE.brand;
  const card = theme?.card ?? PALETTE.card;
  const line = theme?.line ?? PALETTE.line;
  const cardRadius = theme?.cardRadius ?? 8;
  const muted = theme?.muted ?? PALETTE.muted;
  const prefix = theme
    ? `<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">` +
      `<!--[if mso]><style>table,td,p,a,span{font-family:${theme.msoBodyFont} !important;}h1{font-family:${theme.msoHeadingFont} !important;}</style><![endif]-->` +
      (preheader
        ? `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;opacity:0;">${escapeHtml(preheader)}</div>`
        : '')
    : '';
  const top = theme?.logo
    ? `<img src="${escapeHtml(theme.logo.src)}" width="${theme.logo.width}" alt="${escapeHtml(theme.logo.alt)}" style="display:block;width:${theme.logo.width}px;max-width:100%;height:auto;border:0;">`
    : escapeHtml(storeName);
  return `${prefix}<div style="margin:0;padding:24px 12px;background:${paper};font-family:${bodyFont};color:${ink};-webkit-font-smoothing:antialiased;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;margin:0 auto;">
    <tr>
      <td style="padding:0 4px 16px;font-family:${headingFont};font-size:22px;letter-spacing:-0.01em;color:${headingColor};">
        ${top}
      </td>
    </tr>
    <tr>
      <td style="background:${card};border:1px solid ${line};border-radius:${cardRadius}px;padding:32px 28px;">
        <h1 style="margin:0;font-family:${headingFont};font-size:24px;font-weight:400;line-height:1.25;color:${headingColor};">${escapeHtml(heading)}</h1>
        ${subheading ? `<p style="margin:8px 0 0;font-size:14px;color:${muted};">${subheading}</p>` : ''}
        ${body}
      </td>
    </tr>
    ${
      (footer
        ? `<tr><td style="padding:16px 4px 0;font-size:12px;line-height:1.5;color:${muted};">${footer}</td></tr>`
        : '') +
      (theme?.poweredBy
        ? `<tr><td style="padding:12px 4px 0;font-size:11px;line-height:1.5;color:${muted};">${POWERED_BY}</td></tr>`
        : '')
    }
  </table>
</div>`;
}

export interface LineItem {
  /** Pre-built <td> for the thumbnail, or '' for no image column. */
  thumb: string;
  name: string;
  quantity: number;
  amount: string;
}

export interface TotalRow {
  label: string;
  amount: string;
  strong?: boolean;
}

/** Line items with a right-aligned totals block beneath them. */
export function emailItemsTable(items: LineItem[], totals: TotalRow[], theme?: EmailTheme): string {
  const line = theme?.line ?? PALETTE.line;
  const muted = theme?.muted ?? PALETTE.muted;
  const brand = theme?.brand ?? PALETTE.brand;
  const text = theme?.ink ?? PALETTE.text;
  const rows = items
    .map(
      (it) => `<tr>
      ${it.thumb}
      <td style="padding:10px 8px;font-size:14px;line-height:1.4;border-bottom:1px solid ${line};">
        ${escapeHtml(it.name)}
        <span style="color:${muted};">&times; ${it.quantity}</span>
      </td>
      <td style="padding:10px 0;font-size:14px;text-align:right;white-space:nowrap;border-bottom:1px solid ${line};">${it.amount}</td>
    </tr>`,
    )
    .join('');

  const totalRows = totals
    .map(({ label, amount, strong }) => {
      const weight = strong ? 'font-weight:600;' : '';
      const size = strong ? 'font-size:16px;' : 'font-size:14px;';
      const rule = strong ? `border-top:1px solid ${line};` : '';
      const color = strong ? brand : muted;
      return `<tr>
        <td style="padding:8px 8px 0;${size}${weight}${rule}color:${color};text-align:right;">${escapeHtml(label)}</td>
        <td style="padding:8px 0 0;${size}${weight}${rule}color:${strong ? brand : text};text-align:right;white-space:nowrap;width:96px;">${amount}</td>
      </tr>`;
    })
    .join('');

  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;border-collapse:collapse;">
    ${rows}
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;border-collapse:collapse;">
    ${totalRows}
  </table>`;
}
