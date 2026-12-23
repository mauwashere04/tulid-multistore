/**
 * Thumbnails for the /app/theme page. Kept apart from picker.ts (which imports the whole theme registry) so the small
 * card component can use it without pulling every theme into its module graph.
 *
 * A thumbnail is a static file in public/theme-previews/. Sari, Court and Bloom have real screenshots (JPG). GFG has
 * an illustration drawn from its defaults (SVG) until a real capture exists: save it as theme-gfg-desktop.jpg and change
 * the one line below. The file is laid over the CSS wireframe, so a theme without one, or one that fails to load,
 * shows the wireframe and never a broken picture.
 */
const PREVIEW_FILES: Record<string, string> = {
  sari: 'theme-sari-desktop.jpg',
  court: 'theme-court-desktop.jpg',
  bloom: 'theme-bloom-desktop.jpg',
  gfg: 'theme-gfg-desktop.svg',
};

export const THEMES_WITH_PREVIEW_IMAGE = Object.keys(PREVIEW_FILES);

/** The thumbnail URL for a theme, or null when it has none. */
export function themePreviewSrc(id: string | null | undefined): string | null {
  return id != null && Object.hasOwn(PREVIEW_FILES, id) ? `/theme-previews/${PREVIEW_FILES[id]}` : null;
}

/** Which CSS wireframe a theme draws: its own for the launch templates, a plain one for everything else. */
export function themeWireId(id: string | null | undefined): string {
  return id === 'sari' || id === 'court' || id === 'bloom' || id === 'gfg' ? id : 'plain';
}
