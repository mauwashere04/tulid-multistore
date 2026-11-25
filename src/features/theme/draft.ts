import type { InstallContent } from './db';
import { defaultSectionsFor, defaultsFor } from './editor';
import type { ThemeInstall } from './installs';
import { pickerThemes } from '../../themes/picker';
import { getTheme } from '../../themes/resolve';
import type { ThemeEntry } from '../../themes/types';

function copyOf(live: ThemeInstall, entry: ThemeEntry): InstallContent {
  return {
    themeId: entry.id,
    themeVersion: entry.manifest.version,
    name: `${live.name} (draft)`.slice(0, 60),
    settings: { ...live.settings },
    sections: live.sections.map((section) => ({ ...section, settings: { ...section.settings } })),
  };
}

function defaultsOf(entry: ThemeEntry): InstallContent {
  return {
    themeId: entry.id,
    themeVersion: entry.manifest.version,
    name: `${entry.manifest.name} (draft)`.slice(0, 60),
    settings: defaultsFor(entry.manifest.settings_schema),
    sections: defaultSectionsFor(entry.manifest),
  };
}

/**
 * What a new draft starts with. `pickedId` '' (the editor's button) keeps the old behaviour: copy the live install,
 * else the store's theme defaults. A picked theme must be one the picker offers this store (else null); picking the
 * live theme copies the live install, any other theme starts from its defaults.
 */
export function draftContent(
  live: ThemeInstall | null,
  pickedId: string,
  tenantThemeId: string | null | undefined,
): InstallContent | null {
  if (pickedId === '') {
    const entry = getTheme(live?.themeId ?? tenantThemeId);
    return live ? copyOf(live, entry) : defaultsOf(entry);
  }
  const entry = pickerThemes(live?.themeId).find((theme) => theme.id === pickedId);
  if (!entry) return null;
  return live && live.themeId === pickedId ? copyOf(live, entry) : defaultsOf(entry);
}
