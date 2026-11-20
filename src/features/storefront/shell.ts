import type { MenuItem } from '../navigation/db';
import { mediaUrl } from '../media/url';
import type { StorefrontAnnouncement, StorefrontFooterInfo, StorefrontLink, StorefrontShellModel } from './models';

/**
 * Builds the header/footer model.
 *
 * Pure by construction: everything it needs is passed in, already loaded. The
 * shell renders on every document route including checkout and the pay page, so
 * adding a query here would put a database round trip on the critical path of
 * the routes least able to afford one. Settings and menus arrive from the single
 * batched read middleware already performs.
 */
export interface ShellInput {
  storeName: string;
  /** Header logo object key, or null for the text fallback. */
  logoImageKey: string | null;
  /** config.images.baseUrl — empty string keeps `/images/...` delivery. */
  imageBaseUrl: string;
  /** Already decided upstream (buildAnnouncementView): off, empty and out-of-schedule bars arrive as null. */
  announcement: StorefrontAnnouncement | null;
  /** Already decided upstream (buildFooterInfo). Optional: absent = null, and the theme shows its plain copyright line. */
  footerInfo?: StorefrontFooterInfo | null;
  /** Menu items, already filtered to the publishable ones. */
  headerItems: MenuItem[];
  footerItems: MenuItem[];
  /** Current search term, normalized, or '' when not on the search route. */
  searchQuery: string;
  cartEnabled: boolean;
  accountsEnabled: boolean;
  /**
   * Does the store have at least one public blog post? Decided upstream (the middleware's batched read), so this stays
   * pure. Absent = false: a store whose answer is unknown shows no Blog link rather than one that may lead to an empty page.
   */
  hasPublicPosts?: boolean;
}

const toLink = (item: MenuItem): StorefrontLink => ({ text: item.text, href: item.href });

/**
 * The built-in Blog link (Customization 8). It is part of the shell rather than a menu item a merchant must add, so it
 * works for stores whose navigation was set up before the blog existed and for stores created later. It is shown only
 * while the store has at least one public post (published, and its date has passed); a store that does not blog has no
 * Blog link. /blog itself always works and shows an empty state if visited directly. The link goes in the header after the
 * merchant's own links; the footer is untouched.
 */
export const BLOG_LINK: StorefrontLink = { text: 'Blog', href: '/blog' };

export function buildShellModel(input: ShellInput): StorefrontShellModel {
  return {
    storeName: input.storeName,
    logo: input.logoImageKey
      ? {
          src: mediaUrl(input.logoImageKey, input.imageBaseUrl),
          alt: input.storeName,
          // The header logo is above the fold on every route, so it is never
          // lazy. It has no responsive ladder — one small asset, no usage
          // variants — which is why it carries no srcset or sizes.
          priority: true,
        }
      : null,
    announcement: input.announcement,
    headerLinks: [...input.headerItems.map(toLink), ...(input.hasPublicPosts ? [BLOG_LINK] : [])],
    footerLinks: input.footerItems.map(toLink),
    footerInfo: input.footerInfo ?? null,
    search: { action: '/search', query: input.searchQuery },
    cart: { enabled: input.cartEnabled, href: '/cart' },
    account: { enabled: input.accountsEnabled, href: '/account' },
  };
}
