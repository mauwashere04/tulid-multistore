import type { SettingField, ThemeManifest } from '../../themes/types';
import type { ThemeSettings, ThemeSettingValue } from './installs';

/**
 * A store's theme settings as inline CSS custom properties (tulid M2).
 *
 * The theme's static stylesheet carries the theme's DEFAULT tokens. A store's choices are layered on top at request
 * time as `:root{--color-brand:#14532d;…}` in a <style> element after the stylesheet link. Utilities compiled by
 * Tailwind read these variables (`bg-brand` is `background-color: var(--color-brand)`), so the override needs no
 * rebuild and no deploy.
 *
 * The output is embedded as raw CSS, so NOTHING here interpolates a raw stored string:
 *   - colours must be #rrggbb,
 *   - fonts are ids that resolve to a stack from the theme's own manifest (code), never to stored text,
 *   - numbers are clamped to the manifest's min..max.
 * Anything that does not validate is skipped, so a corrupt row degrades to the theme's defaults.
 */

const HEX = /^#[0-9a-fA-F]{6}$/;
/** Characters that could end a declaration, a rule or the <style> element. Manifest stacks are code, but belt and braces. */
const UNSAFE = /[;{}<>\\]/;

/** The CSS value for one setting, or null when it is not a valid value for the field. */
export function cssValue(field: SettingField, value: ThemeSettingValue | undefined, manifest: Pick<ThemeManifest, 'fonts'>): string | null {
  switch (field.type) {
    case 'color':
      return typeof value === 'string' && HEX.test(value) ? value.toLowerCase() : null;
    case 'font': {
      const font = manifest.fonts.find((candidate) => candidate.id === value);
      return font && !UNSAFE.test(font.stack) ? font.stack : null;
    }
    case 'range': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      const min = field.min ?? Number.NEGATIVE_INFINITY;
      const max = field.max ?? Number.POSITIVE_INFINITY;
      const clamped = Math.min(max, Math.max(min, value));
      return `${clamped}${field.unit ?? ''}`;
    }
    default:
      return null;
  }
}

/**
 * `:root{...}` for the settings that differ from the theme's defaults, or '' when there is nothing to override.
 * Only fields with a `cssVar` take part; a value equal to the manifest default is omitted because the static
 * stylesheet already provides it.
 */
export function buildThemeVars(manifest: ThemeManifest, settings: ThemeSettings): string {
  const declarations: string[] = [];
  for (const field of manifest.settings_schema) {
    if (!field.cssVar || !Object.hasOwn(settings, field.id)) continue;
    const css = cssValue(field, settings[field.id], manifest);
    if (css === null) continue;
    if (css === cssValue(field, field.default, manifest)) continue;
    declarations.push(`${field.cssVar}:${css}`);
  }
  return declarations.length > 0 ? `:root{${declarations.join(';')}}` : '';
}
