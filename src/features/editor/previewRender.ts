import type { ThemeManifest } from '../../themes/types';
import type { RenderedSection } from '../theme/sections';
import type { ThemeSettings } from '../theme/installs';
import { buildThemeVars } from '../theme/vars';

/**
 * Server-side fragment rendering for the visual editor's live preview (M8C part B).
 *
 * The editor sends its document to POST /app/api/editor/preview; the route loads the sections exactly as the storefront
 * does (`loadSections`) and this module turns them into the markup the preview page swaps in. Each section is rendered
 * by the theme's own compiled component and wrapped the same way the preview page wraps it on first load
 * (`data-ve-section`), so selection and outlines keep working after a swap. Nothing here writes anything.
 */

const ATTR_SAFE = /^[A-Za-z0-9_-]{1,40}$/;

/** The wrapper the preview page puts around each section. Ids and types come from validated sections, and are checked again. */
export function wrapSection(id: string, type: string, html: string): string {
  if (!ATTR_SAFE.test(id) || !ATTR_SAFE.test(type)) return '';
  return `<div data-ve-section="${id}" data-ve-type="${type}">${html}</div>`;
}

/** The sections, rendered one at a time by `renderOne` (the theme's component), wrapped and joined in order. */
export async function renderFragment(
  sections: RenderedSection[],
  renderOne: (section: RenderedSection) => Promise<string>,
): Promise<string> {
  const parts: string[] = [];
  for (const section of sections) {
    parts.push(wrapSection(section.id, section.type, await renderOne(section)));
  }
  return parts.join('');
}

/**
 * `:root{...}` with EVERY variable the settings drive, including those equal to the theme default. The preview page
 * already carries the saved variables in its own style element; this later style must also reset a value the owner has
 * changed back to its default, which `buildThemeVars` alone would leave out.
 */
export function previewThemeVars(manifest: ThemeManifest, settings: ThemeSettings): string {
  const forced: ThemeManifest = {
    ...manifest,
    settings_schema: manifest.settings_schema.map((field) => ({ ...field, default: null })),
  };
  return buildThemeVars(forced, settings);
}

/** Render real theme section components to HTML with Astro's container API (no database access of its own). */
export async function renderSectionsWithContainer(sections: RenderedSection[], locals: App.Locals): Promise<string> {
  const { experimental_AstroContainer: AstroContainer } = await import('astro/container');
  const container = await AstroContainer.create();
  return renderFragment(sections, (section) =>
    container.renderToString(section.Component, { props: { model: section.model }, locals }),
  );
}
