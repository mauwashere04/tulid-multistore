import type { StorefrontPopup } from '../storefront/models';
import { popupCandidates } from './eligibility';
import {
  DEFAULT_SUBSCRIBE_LABEL,
  DEFAULT_SUCCESS_MESSAGE,
  popupContentHash,
  type Popup,
} from './popup';

export interface PopupViewOptions {
  /** The page's own path inside the store (`/`, `/products/mug`). */
  path: string;
  now: Date;
  /** Maps a store-relative path onto the store's public address (storeUrl). */
  resolveHref: (path: string) => string;
  /** Origins that count as this store, for deciding whether an absolute link is internal. */
  internalOrigins: readonly string[];
  /** A media key -> its public URL. */
  imageUrl: (imageKey: string) => string;
  /** A popup's public ID -> the store-addressed sign-up endpoint. */
  signupUrl: (publicId: string) => string;
}

/**
 * The popups to send to the browser for this page, best priority first, or null when there are none (so the page
 * renders no popup markup and no popup script at all).
 */
export function buildStorefrontPopups(popups: readonly Popup[], options: PopupViewOptions): StorefrontPopup[] | null {
  const candidates = popupCandidates(popups, options.path, options.now);
  if (candidates.length === 0) return null;
  return candidates.map((p): StorefrontPopup => {
    let button: StorefrontPopup['button'] = null;
    if (p.type === 'promo' && p.buttonLabel !== '' && p.buttonHref !== '') {
      const relative = p.buttonHref.startsWith('/');
      button = {
        label: p.buttonLabel,
        href: relative ? options.resolveHref(p.buttonHref) : p.buttonHref,
        external: !relative && !options.internalOrigins.includes(new URL(p.buttonHref).origin),
      };
    }
    return {
      id: p.publicId,
      hash: popupContentHash(p),
      type: p.type,
      layout: p.layout,
      heading: p.heading,
      body: p.body,
      image: p.imageKey ? { src: options.imageUrl(p.imageKey), width: p.imageWidth, height: p.imageHeight } : null,
      button,
      newsletter:
        p.type === 'newsletter'
          ? {
              submitLabel: p.buttonLabel || DEFAULT_SUBSCRIBE_LABEL,
              successMessage: p.successMessage || DEFAULT_SUCCESS_MESSAGE,
              signupUrl: options.signupUrl(p.publicId),
            }
          : null,
      bgColor: p.bgColor,
      textColor: p.textColor,
      trigger: { type: p.triggerType, value: p.triggerValue },
      frequency: { type: p.frequencyType, days: p.frequencyDays },
      startsAt: p.startsAt || null,
      endsAt: p.endsAt || null,
    };
  });
}
