import type { AstroCookies } from 'astro';
import { adminPath } from '../../config/addressing';
import type { StorefrontPopup } from '../storefront/models';
import {
  DEFAULT_POPUP,
  DEFAULT_SUBSCRIBE_LABEL,
  DEFAULT_SUCCESS_MESSAGE,
  FREQUENCY_TYPES,
  LAYOUTS,
  POPUP_TYPES,
  TRIGGER_TYPES,
  type PopupFormValues,
} from './popup';

/** Helpers the popup admin pages share. */

/** Every string field of a posted form, as typed. Fields the browser omits (an unchecked box) stay omitted. */
export function readPostedValues(form: FormData): PopupFormValues {
  const posted: PopupFormValues = {};
  for (const [key, value] of form.entries()) if (typeof value === 'string') posted[key] = value;
  return posted;
}

const HEX = /^#[0-9a-f]{6}$/i;
const pick = <T extends string>(list: readonly T[], value: string | undefined, fallback: T): T =>
  (list as readonly string[]).includes(value ?? '') ? (value as T) : fallback;
const whole = (value: string | undefined, fallback: number): number => (/^\d{1,6}$/.test(value ?? '') ? Number(value) : fallback);

/**
 * The form as a popup the preview card can draw: tolerant of half-typed input (a bad colour or number falls back to
 * the default), because it only has to look right, not be saveable. The form's script keeps it current after that.
 */
export function previewPopup(
  values: PopupFormValues,
  image: { src: string; width: number | null; height: number | null } | null,
): StorefrontPopup {
  const type = pick(POPUP_TYPES, values.type, 'newsletter');
  const label = (values.button_label ?? '').trim();
  return {
    id: 'preview',
    hash: 'preview',
    type,
    layout: pick(LAYOUTS, values.layout, 'modal'),
    heading: (values.heading ?? '').trim() || 'Your heading',
    body: (values.body ?? '').trim(),
    image,
    button: type === 'promo' && label ? { label, href: '#', external: false } : null,
    newsletter:
      type === 'newsletter'
        ? { submitLabel: label || DEFAULT_SUBSCRIBE_LABEL, successMessage: DEFAULT_SUCCESS_MESSAGE, signupUrl: '' }
        : null,
    bgColor: HEX.test(values.bg_color ?? '') ? (values.bg_color as string).toLowerCase() : DEFAULT_POPUP.bgColor,
    textColor: HEX.test(values.text_color ?? '') ? (values.text_color as string).toLowerCase() : DEFAULT_POPUP.textColor,
    trigger: { type: pick(TRIGGER_TYPES, values.trigger_type, 'time'), value: whole(values.trigger_value, 5) },
    frequency: { type: pick(FREQUENCY_TYPES, values.frequency_type, 'session'), days: whole(values.frequency_days, 7) },
    startsAt: null,
    endsAt: null,
  };
}

// ── one-shot messages across the Post/Redirect/Get ─────────────────────────────────────────────────────────────

const FLASH = 'popups_flash';

/** A message for the next /app/popups page the owner opens. `error` marks one that is not good news. */
export function setFlash(cookies: AstroCookies, message: string, kind: 'ok' | 'error' = 'ok'): void {
  cookies.set(FLASH, `${kind}:${message}`, { path: adminPath('/popups'), maxAge: 15, httpOnly: true, sameSite: 'lax' });
}

/** The pending message, if any, and clear it. */
export function takeFlash(cookies: AstroCookies): { message: string; kind: 'ok' | 'error' } | null {
  const raw = cookies.get(FLASH)?.value;
  if (!raw) return null;
  cookies.delete(FLASH, { path: adminPath('/popups') });
  const kind = raw.startsWith('error:') ? 'error' : 'ok';
  return { message: raw.replace(/^(ok|error):/, ''), kind };
}
