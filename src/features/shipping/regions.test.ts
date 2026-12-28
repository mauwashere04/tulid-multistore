import { describe, expect, it } from 'vitest';
import { CATCH_ALL, isCountryCode } from './countries';
import { SHIPPING_LIMITS } from './settings';
import { REGION_PRESETS, presetActive, togglePreset } from './regions';

describe('region presets', () => {
  it('use only real codes (or the catch-all alone) and fit in one zone', () => {
    for (const preset of REGION_PRESETS) {
      if (preset.codes.includes(CATCH_ALL)) expect(preset.codes).toEqual([CATCH_ALL]);
      else for (const code of preset.codes) expect(isCountryCode(code), `${preset.key}: ${code}`).toBe(true);
      expect(new Set(preset.codes).size).toBe(preset.codes.length);
      expect(preset.codes.length).toBeLessThanOrEqual(SHIPPING_LIMITS.countriesPerZone);
    }
  });

  it('has the six merchant presets, with all 27 EU member states', () => {
    expect(REGION_PRESETS.map((p) => p.key)).toEqual(['world', 'north-america', 'uk', 'eu', 'anz', 'apac']);
    expect(REGION_PRESETS.find((p) => p.key === 'eu')?.codes).toHaveLength(27);
    expect(REGION_PRESETS.find((p) => p.key === 'eu')?.codes).not.toContain('GB');
  });
});

describe('togglePreset', () => {
  it('adds a region after the current selection, without duplicates, and drops Rest of world', () => {
    expect(togglePreset(['GB', 'US'], 'north-america')).toEqual(['GB', 'US', 'CA']);
    expect(togglePreset([CATCH_ALL], 'uk')).toEqual(['GB']);
  });

  it('Rest of world replaces any countries', () => {
    expect(togglePreset(['US', 'CA'], 'world')).toEqual([CATCH_ALL]);
  });

  it('removes a fully selected region again', () => {
    expect(togglePreset(['GB', 'US', 'CA'], 'north-america')).toEqual(['GB']);
    expect(togglePreset([CATCH_ALL], 'world')).toEqual([]);
    expect(presetActive(['US', 'CA'], 'north-america')).toBe(true);
    expect(presetActive(['US'], 'north-america')).toBe(false);
  });

  it('ignores an unknown preset', () => {
    expect(togglePreset(['US'], 'mars')).toEqual(['US']);
    expect(presetActive(['US'], 'mars')).toBe(false);
  });
});
