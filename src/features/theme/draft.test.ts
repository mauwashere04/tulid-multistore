import { describe, expect, it } from 'vitest';
import { draftContent } from './draft';
import { defaultSectionsFor, defaultsFor } from './editor';
import type { ThemeInstall } from './installs';
import { pickerThemes } from '../../themes/picker';
import { getTheme } from '../../themes/resolve';

const ESSENTIALS = getTheme('essentials').manifest;
const FORK = getTheme('essentials-fork').manifest;

function install(themeId: string, name: string): ThemeInstall {
  const manifest = getTheme(themeId).manifest;
  return {
    id: `ti_${themeId}`,
    themeId,
    themeVersion: manifest.version,
    name,
    role: 'live',
    settings: defaultsFor(manifest.settings_schema),
    sections: defaultSectionsFor(manifest),
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const types = (sections: { type: string }[]) => sections.map((section) => section.type);

describe('draftContent', () => {
  it('copies the live install when no theme is picked', () => {
    const live = install('essentials', 'Shop look');
    const content = draftContent(live, '', 'essentials');
    expect(content?.themeId).toBe('essentials');
    expect(content?.name).toBe('Shop look (draft)');
    expect(content?.settings).toEqual(live.settings);
    expect(types(content?.sections ?? [])).toEqual(types(live.sections));
  });

  it("keeps today's behaviour with no live install and no pick: the tenant's theme defaults", () => {
    const content = draftContent(null, '', 'essentials-fork');
    expect(content?.themeId).toBe('essentials-fork');
    expect(content?.name).toBe(`${FORK.name} (draft)`);
  });

  it('starts a picked theme other than the live one from its defaults', () => {
    const content = draftContent(install('essentials-fork', 'Fork look'), 'essentials', null);
    expect(content?.themeId).toBe('essentials');
    expect(content?.name).toBe(`${ESSENTIALS.name} (draft)`);
    expect(types(content?.sections ?? [])).toEqual(types(defaultSectionsFor(ESSENTIALS)));
    expect(content?.settings).toEqual(defaultsFor(ESSENTIALS.settings_schema));
  });

  it('refuses a hidden theme the store is not on', () => {
    expect(draftContent(install('essentials', 'Shop look'), 'essentials-fork', null)).toBeNull();
  });

  it('copies the live install when the store picks the hidden theme it is already on', () => {
    const live = install('essentials-fork', 'Fork look');
    const content = draftContent(live, 'essentials-fork', null);
    expect(content?.themeId).toBe('essentials-fork');
    expect(content?.themeVersion).toBe(FORK.version);
    expect(content?.name).toBe('Fork look (draft)');
    expect(content?.settings).toEqual(live.settings);
    expect(content?.sections).toEqual(live.sections);
  });

  it('refuses an unknown theme', () => {
    expect(draftContent(install('essentials', 'Shop look'), 'no-such-theme', null)).toBeNull();
  });
});

describe('pickerThemes', () => {
  it('hides Essentials Fork unless it is the current theme', () => {
    expect(pickerThemes().map((theme) => theme.id)).not.toContain('essentials-fork');
    expect(pickerThemes('essentials-fork').map((theme) => theme.id)).toContain('essentials-fork');
  });
});
