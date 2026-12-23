/**
 * The postMessage protocol between the visual editor (parent window) and the storefront preview (the iframe) (M8C-B).
 *
 * Both sides accept a message only from their own origin (`sameOrigin`) and only when it has one of the shapes below
 * (`isEditorMessage`, `isPreviewMessage`), so a page that is not the editor cannot drive the preview and the preview
 * cannot be made to run anything: `ve:render` carries HTML the server rendered for the admin, which the preview
 * swaps in as markup, exactly as the storefront would have served it.
 */

/** Editor to preview. */
export type EditorMessage =
  /** Replace the sections with server-rendered markup and the theme variables with new CSS. */
  | { type: 've:render'; html: string; varsCss: string }
  /** Outline this section (null clears it); `scroll` also brings it into view. */
  | { type: 've:highlight'; id: string | null; scroll?: boolean };

/** Preview to editor. */
export type PreviewMessage = { type: 've:ready' } | { type: 've:select'; id: string };

const SECTION_ID = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_HTML = 2_000_000;
const MAX_CSS = 20_000;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

export function isEditorMessage(value: unknown): value is EditorMessage {
  const m = record(value);
  if (!m) return false;
  if (m.type === 've:render') {
    return (
      typeof m.html === 'string' &&
      m.html.length <= MAX_HTML &&
      typeof m.varsCss === 'string' &&
      m.varsCss.length <= MAX_CSS &&
      !/[<>]/.test(m.varsCss)
    );
  }
  if (m.type === 've:highlight') {
    return (
      (m.id === null || (typeof m.id === 'string' && SECTION_ID.test(m.id))) &&
      (m.scroll === undefined || typeof m.scroll === 'boolean')
    );
  }
  return false;
}

export function isPreviewMessage(value: unknown): value is PreviewMessage {
  const m = record(value);
  if (!m) return false;
  if (m.type === 've:ready') return true;
  return m.type === 've:select' && typeof m.id === 'string' && SECTION_ID.test(m.id);
}

/** A message is trusted only when it comes from this page's own origin. */
export function sameOrigin(eventOrigin: string, ownOrigin: string): boolean {
  return eventOrigin !== '' && eventOrigin !== 'null' && eventOrigin === ownOrigin;
}
