/**
 * Types for the theme registry (tulid M2).
 *
 * A theme is a package under src/themes/<id>/ described by theme.json. At build time scripts/theme-registry.mjs
 * generates src/themes/registry.ts, which imports every package's compiled components into the ONE Worker. At
 * request time a store picks one entry by id; nothing here interprets templates at runtime.
 */

/** An imported `.astro` component. Astro does not export a public component type for dynamic use. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ThemeComponent = any;

export type SettingType =
  | 'color'
  | 'font'
  | 'image'
  | 'text'
  | 'richtext'
  | 'range'
  | 'select'
  | 'menu'
  | 'toggle';

export type SettingValue = string | number | boolean | null;

/** One editable setting (theme-wide, or one field of a section). The Shopify settings_schema equivalent. */
export interface SettingField {
  id: string;
  type: SettingType;
  label: string;
  default: SettingValue;
  /** `select` only: the allowed values. `font` takes its options from the manifest's `fonts`. */
  options?: { value: string; label: string }[];
  /** `select` only: options come from the store's own data instead of the manifest. */
  source?: 'collections';
  /** `range` only. */
  min?: number;
  max?: number;
  step?: number;
  /** `range` only: unit appended when the value is written to a CSS variable (e.g. "px"). */
  unit?: string;
  /** `color`, `font` and `range`: the CSS custom property this setting drives at runtime. */
  cssVar?: string;
}

export interface SectionSchema {
  label: string;
  schema: SettingField[];
  max_blocks?: number;
}

/** A font the theme offers. Only these can be chosen in the admin. `files` are self-hosted woff2 paths (may be empty
 *  for system stacks); `stack` is the CSS font-family value the setting resolves to. */
export interface ThemeFont {
  id: string;
  family: string;
  stack: string;
  files: string[];
  license: string;
}

export interface ThemeManifest {
  id: string;
  name: string;
  version: string;
  extends?: string;
  /** The storefront contract version the six root components implement. */
  contract: string;
  settings_schema: SettingField[];
  sections: Record<string, SectionSchema>;
  /** Default section list per page type. An entry is `type` or `type:name`. */
  templates: Record<string, string[]>;
  fonts: ThemeFont[];
}

/** The storefront contract: the six components every theme provides at its package root. */
export interface ThemeComponents {
  Header: ThemeComponent;
  Footer: ThemeComponent;
  Catalog: ThemeComponent;
  ProductCard: ThemeComponent;
  ProductDetail: ThemeComponent;
  ContentPage: ThemeComponent;
}

export interface ThemeEntry {
  id: string;
  manifest: ThemeManifest;
  /** The theme's `<head>` partial: static stylesheet link, font preloads and per-store CSS variables. */
  Layout: ThemeComponent;
  /** Section components by type. Rendered only through this map. */
  sections: Record<string, ThemeComponent>;
  /** Page-type wrappers that lay out a section list (today: `index`). */
  templates: Record<string, ThemeComponent>;
  components: ThemeComponents;
  /** Static, immutable stylesheet: /_themes/<id>/<version>/theme.css. */
  cssHref: string;
}
