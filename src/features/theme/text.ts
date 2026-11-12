import type { ThemeManifest } from '../../themes/types';
import type { ThemeSettings } from './installs';

/**
 * A theme text setting.
 * A saved value is used as stored, including empty (the merchant cleared it).
 * A missing key uses the schema default, which stays the neutral copy.
 */
export function themeText(
  settings: ThemeSettings | undefined,
  manifest: ThemeManifest,
  id: string,
  max = 80,
): string {
  if (settings && Object.hasOwn(settings, id)) {
    const raw = settings[id];
    return typeof raw === 'string' ? raw.trim().slice(0, max) : '';
  }
  const field = manifest.settings_schema.find((item) => item.id === id);
  return typeof field?.default === 'string' ? field.default.trim().slice(0, max) : '';
}
