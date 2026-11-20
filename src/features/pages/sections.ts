import { cleanSections, type SectionInstance } from '../theme/installs.ts';

/**
 * A content page is an ordered list of sections, the same shape the home page uses (Customization 7).
 *
 * The list is stored on the page row (`pages.sections_json`, migration 0009) and rendered by the theme's section
 * components through loadSections(). This module is the pure part: reading the stored JSON safely, the legacy fallback,
 * and the plain Markdown the rest of the code still wants from a page (excerpt, media usage, SEO text).
 */

/** A page body has always been allowed up to this many characters; a text block on a page may now hold all of it. */
export const PAGE_MAX_TEXT = 100_000;

/** The id the migration (and the fallback below) gives the single text block that wraps an old Markdown body. */
export const LEGACY_SECTION_ID = 's_body';

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The sections of a page, ready to edit or render.
 *
 * `sections_json` is untrusted until it has been through cleanSections (malformed entries dropped, ids made unique,
 * count capped). A page that has never been saved as sections (`''`, e.g. one created or seeded after the migration ran)
 * and that still has Markdown gets that Markdown as one text block, so it is never shown empty. A page whose stored list
 * is `[]` was emptied on purpose and stays empty.
 */
export function pageSections(page: { sections_json?: string | null; body_markdown: string }): SectionInstance[] {
  const stored = page.sections_json ?? '';
  if (stored !== '') return cleanSections(parseJson(stored), PAGE_MAX_TEXT);
  if (page.body_markdown.trim() === '') return [];
  return [wrapMarkdown(page.body_markdown)];
}

/** One text block holding a Markdown body: what the migration does in SQL, for pages the migration never saw. */
export function wrapMarkdown(markdown: string): SectionInstance {
  return { id: LEGACY_SECTION_ID, type: 'rich-text', settings: { heading: '', body: markdown } };
}

export function serializeSections(sections: SectionInstance[]): string {
  return JSON.stringify(sections);
}

/**
 * The page's text as one Markdown string: each text block's heading (as a level-2 heading) and body, in order.
 * Other section types (banner, product grid) carry no page text. This is what `body_markdown` mirrors, and what the
 * excerpt, the SEO suggestions and the media-usage scan read.
 */
export function sectionsMarkdown(sections: SectionInstance[]): string {
  const parts: string[] = [];
  for (const section of sections) {
    if (section.type !== 'rich-text') continue;
    const heading = typeof section.settings.heading === 'string' ? section.settings.heading.trim() : '';
    const body = typeof section.settings.body === 'string' ? section.settings.body : '';
    if (heading) parts.push(`## ${heading}`);
    if (body.trim()) parts.push(body);
  }
  return parts.join('\n\n');
}
