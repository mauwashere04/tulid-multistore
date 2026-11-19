import { isWithinWindow } from '../announcement/schedule';
import { isExcludedPath, normalizePath } from './paths';
import type { PopupConfig } from './popup';

/**
 * Which popups MAY appear on a page, decided on the server from what it knows: the page and the clock. Pure.
 *
 * Frequency ("once per session", "once every N days") is the other half of eligibility and cannot be decided here: it
 * lives in the shopper's browser (localStorage), and pages are cached and shared. So the server hands the browser an
 * ordered list of candidates and the inline script (storefront/controls/popupScript.ts) shows the FIRST one whose
 * frequency allows it, never more than one.
 */

type Targeting = Pick<PopupConfig, 'enabled' | 'pagesMode' | 'paths' | 'startsAt' | 'endsAt'>;

/** Does the popup's "pages" choice cover `path`? Never true for a page popups are banned from. */
export function popupCoversPath(popup: Pick<PopupConfig, 'pagesMode' | 'paths'>, path: string): boolean {
  if (isExcludedPath(path)) return false;
  const here = normalizePath(path).toLowerCase();
  switch (popup.pagesMode) {
    case 'all':
      return true;
    case 'home':
      return here === '/';
    case 'paths':
      return popup.paths.some((p) => normalizePath(p).toLowerCase() === here);
  }
}

/** On, covering this page, and inside its schedule at `now`. */
export function isPopupEligible(popup: Targeting, path: string, now: Date): boolean {
  return popup.enabled && popupCoversPath(popup, path) && isWithinWindow(popup.startsAt, popup.endsAt, now);
}

/**
 * The popups the browser may choose from on `path`, in priority order (lowest `position` first, ties by `id`).
 * Empty = nothing to render and no script to load.
 */
export function popupCandidates<T extends Targeting & { position: number; id: number }>(
  popups: readonly T[],
  path: string,
  now: Date,
): T[] {
  return popups
    .filter((p) => isPopupEligible(p, path, now))
    .sort((a, b) => a.position - b.position || a.id - b.id);
}
