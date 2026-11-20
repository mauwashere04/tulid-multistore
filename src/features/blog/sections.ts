import type { SectionInstance } from '../theme/installs.ts';
import { PAGE_MAX_TEXT, pageSections, sectionsMarkdown, serializeSections } from '../pages/sections.ts';

/**
 * A blog post's body is the same ordered section list a content page has (Customization 8 reuses Customization 7), so the
 * parsing, cleaning, text mirror and serialising are the pages module's. This file only gives them post names, and the
 * one thing that differs: a post has no legacy Markdown column to fall back on.
 */

/** Text blocks in a post may be as long as on a page. */
export const POST_MAX_TEXT = PAGE_MAX_TEXT;

export { sectionsMarkdown, serializeSections };

/** The sections of a post, ready to edit or render (malformed stored JSON is cleaned, never trusted). */
export function postSections(post: { sections_json: string }): SectionInstance[] {
  return pageSections({ sections_json: post.sections_json, body_markdown: '' });
}

/** What a new draft starts with: one empty text block, so the editor opens on a writing box. */
export const NEW_POST_SECTIONS: SectionInstance[] = [
  { id: 's_body', type: 'rich-text', settings: { heading: '', body: '' } },
];
