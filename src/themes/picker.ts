import { THEMES } from './registry';
import type { ThemeEntry } from './types';

// Essentials stays the default for a store that has not chosen. Essentials Fork is the palette proof.
// Neither is a launch template, so both stay out of Templates unless the store is already on that theme.
export const HIDDEN_FROM_PICKER = new Set(['essentials-fork', 'essentials']);

/** Card copy for the theme page. Not in theme.json: the registry validates that file. */
export const THEME_CARD_COPY: Record<string, { description: string; fontPair: string }> = {
  sari: {
    description: 'Bright, friendly home and lifestyle store',
    fontPair: 'Bricolage Grotesque + Figtree',
  },
  court: {
    description: 'Dark, bold sports and streetwear',
    fontPair: 'Anton + Barlow',
  },
  bloom: {
    description: 'Soft editorial beauty and wellness',
    fontPair: 'Instrument Serif + Instrument Sans',
  },
  gfg: {
    description: 'Clean, athletic fitness gear with a dark header and forest-green accents',
    fontPair: 'Work Sans',
  },
};

const PICKER_ORDER = ['sari', 'court', 'bloom', 'gfg'];

/**
 * The themes an owner can pick: Sari, Court, Bloom, GFG, then the current theme when it is hidden.
 * A hidden theme is still listed when it is the store's current theme, so a store already on it keeps seeing it.
 */
export function pickerThemes(currentId?: string | null): ThemeEntry[] {
  const visible = Object.values(THEMES).filter(
    (theme) => !HIDDEN_FROM_PICKER.has(theme.id) || (currentId != null && theme.id === currentId),
  );
  const rank = (id: string) => {
    const index = PICKER_ORDER.indexOf(id);
    return index === -1 ? PICKER_ORDER.length : index;
  };
  return visible.slice().sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}
