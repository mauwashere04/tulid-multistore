import { THEMES } from './registry';
import type { ThemeEntry } from './types';

/**
 * Which theme a request renders with.
 *
 * Every package theme is compiled into the one Worker (see registry.ts); this only picks an entry. An unknown or
 * missing id falls back to DEFAULT_THEME_ID instead of failing, so a store that points at a theme that was removed
 * keeps rendering. `Object.hasOwn` keeps ids like "constructor" from resolving to something on the prototype.
 */
export const DEFAULT_THEME_ID = 'essentials';

export function getTheme(id: string | null | undefined): ThemeEntry {
  return (id && Object.hasOwn(THEMES, id) ? THEMES[id] : THEMES[DEFAULT_THEME_ID]) as ThemeEntry;
}

/**
 * The theme for this request: the store's live install (database) when it has one, else the store's default theme
 * id from the tenant registry (the tenants table), else the default theme.
 */
export function themeFor(locals: App.Locals): ThemeEntry {
  return getTheme(locals.theme?.themeId ?? locals.tenant?.themeId);
}
