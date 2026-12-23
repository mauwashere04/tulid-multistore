/**
 * Thumbnails for the /app/theme page. Kept apart from picker.ts (which imports the whole theme registry) so the small
 * card component can use it without pulling every theme into its module graph.
 *
 * A real screenshot is a static file in public/theme-previews/, named theme-<id>-desktop.jpg. It is laid over the CSS
 * wireframe, so a theme without a screenshot (or a screenshot that has not been copied in yet) shows the wireframe
 * and never a broken picture.
 */
export const THEMES_WITH_PREVIEW_IMAGE = ['sari', 'court', 'bloom'];

/** The thumbnail URL for a theme, or null when it has none. */
export function themePreviewSrc(id: string | null | undefined): string | null {
  return id != null && THEMES_WITH_PREVIEW_IMAGE.includes(id) ? `/theme-previews/theme-${id}-desktop.jpg` : null;
}

/** Which CSS wireframe a theme draws: its own for the launch templates, a plain one for everything else. */
export function themeWireId(id: string | null | undefined): string {
  return id === 'sari' || id === 'court' || id === 'bloom' || id === 'gfg' ? id : 'plain';
}
