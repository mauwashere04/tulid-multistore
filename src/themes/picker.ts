import { THEMES } from './registry';
import type { ThemeEntry } from './types';

// Palette proof with Essentials' templates, kept for tests and the beta seed, not a launch theme.
export const HIDDEN_FROM_PICKER = new Set(['essentials-fork']);

/**
 * The themes an owner can pick, in registry order. A hidden theme is still listed when it is the store's current
 * theme, so a store already on it keeps seeing its own theme.
 */
export function pickerThemes(currentId?: string | null): ThemeEntry[] {
  return Object.values(THEMES).filter(
    (theme) => !HIDDEN_FROM_PICKER.has(theme.id) || (currentId != null && theme.id === currentId),
  );
}
