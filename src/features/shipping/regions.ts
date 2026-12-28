import { CATCH_ALL } from './countries';

/**
 * One-click destination presets for a shipping zone (/app/shipping). A preset only edits the zone's `countries`
 * list, the same ISO alpha-2 codes (or the '*' catch-all) the form has always posted, so stored zones are unchanged.
 * The server (no-JS row action) and the picker script both call togglePreset, so they cannot disagree.
 */
export interface RegionPreset {
  key: string;
  label: string;
  /** ['*'] for the catch-all; otherwise real codes. */
  codes: readonly string[];
}

const EU = 'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK';
const APAC = 'AU NZ JP KR CN HK MO TW SG MY TH ID PH VN KH LA MM BN IN BD LK NP PK MN FJ PG';

export const REGION_PRESETS: readonly RegionPreset[] = Object.freeze([
  { key: 'world', label: 'Rest of World / All Countries', codes: [CATCH_ALL] },
  { key: 'north-america', label: 'North America (US & CA)', codes: ['US', 'CA'] },
  { key: 'uk', label: 'United Kingdom', codes: ['GB'] },
  { key: 'eu', label: 'European Union', codes: EU.split(' ') },
  { key: 'anz', label: 'Australia & NZ', codes: ['AU', 'NZ'] },
  { key: 'apac', label: 'Asia-Pacific', codes: APAC.split(' ') },
]);

export function findPreset(key: string): RegionPreset | undefined {
  return REGION_PRESETS.find((p) => p.key === key);
}

/** True when every code of the preset is already selected. */
export function presetActive(current: readonly string[], key: string): boolean {
  const preset = findPreset(key);
  if (!preset) return false;
  const have = new Set(current);
  return preset.codes.every((c) => have.has(c));
}

/**
 * Click on a preset. Rest of world replaces the selection (it cannot be combined with countries); a region adds its
 * countries and drops Rest of world. Clicking a preset that is fully selected removes its codes again.
 * An unknown key changes nothing.
 */
export function togglePreset(current: readonly string[], key: string): string[] {
  const preset = findPreset(key);
  if (!preset) return [...current];
  if (presetActive(current, key)) {
    const drop = new Set(preset.codes);
    return current.filter((c) => !drop.has(c));
  }
  if (preset.codes.includes(CATCH_ALL)) return [CATCH_ALL];
  const out = current.filter((c) => c !== CATCH_ALL);
  for (const code of preset.codes) if (!out.includes(code)) out.push(code);
  return out;
}
