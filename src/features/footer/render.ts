import type { StorefrontFooterInfo } from '../storefront/models';
import { socialIconSvg } from './icons';

/**
 * The footer-info markup, written ONCE. The storefront's <StoreFooterInfo> control renders it inside every theme's footer
 * and the Admin footer page renders (and live-updates) the same string in its preview, so what the owner sees is what
 * shoppers get. Pure: a string in, a string out.
 *
 * Every owner-supplied value goes through esc() on the way in; the only unescaped parts are this file's own constants.
 *
 * What it promises:
 *   - an empty field renders nothing: no wrapper, no separator character (spacing is `gap`, not "·" or "|");
 *   - social links are 44px tap targets with an aria-label "<Store> on <Network>", opening in a new tab with
 *     rel="noopener noreferrer", their icons inline SVG hidden from assistive tech;
 *   - the email is a mailto: link and the phone a tel: link;
 *   - the copyright line is always there (it has a default).
 */

const esc = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export interface FooterInfoStyle {
  /** Extra classes on the root: a theme's own text colour and size. */
  className?: string;
  /** Hover/focus colour of the links (a theme token). */
  linkClass?: string;
}

export function footerInfoHtml(info: StorefrontFooterInfo, style: FooterInfoStyle = {}): string {
  const link = style.linkClass ?? 'hover:text-brand';
  const parts: string[] = [];

  if (info.about) {
    parts.push(`<p data-footer-about class="max-w-xl whitespace-pre-line text-sm leading-relaxed">${esc(info.about)}</p>`);
  }

  if (info.contact.length > 0) {
    const items = info.contact
      .map((c) => {
        const text = esc(c.text);
        const inner = c.href ? `<a href="${esc(c.href)}" class="underline-offset-2 hover:underline ${link}">${text}</a>` : text;
        return `<li data-footer-${c.kind}${c.kind === 'address' ? ' class="whitespace-pre-line"' : ''}>${inner}</li>`;
      })
      .join('');
    parts.push(`<ul data-footer-contact class="flex flex-wrap gap-x-6 gap-y-1 text-sm">${items}</ul>`);
  }

  if (info.socials.length > 0) {
    // -mx keeps the 44px targets from pushing the icons in from the footer's edge.
    const items = info.socials
      .map(
        (s) =>
          `<li><a href="${esc(s.href)}" target="_blank" rel="noopener noreferrer" aria-label="${esc(s.ariaLabel)}" data-network="${esc(s.network)}" class="inline-flex h-11 w-11 items-center justify-center rounded-md ${link}">${socialIconSvg(s.network)}</a></li>`,
      )
      .join('');
    parts.push(`<ul data-footer-socials aria-label="Social media" class="-mx-3 flex flex-wrap">${items}</ul>`);
  }

  if (info.copyright) parts.push(`<p data-footer-copyright class="text-xs">${esc(info.copyright)}</p>`);

  if (parts.length === 0) return '';
  return `<div data-footer-info class="flex w-full flex-col gap-4 normal-case tracking-normal${style.className ? ` ${esc(style.className)}` : ''}">${parts.join('')}</div>`;
}
