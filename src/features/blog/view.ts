import { markdownExcerpt } from '../pages/markdown.ts';
import type { PostSummary } from './db.ts';
import { postSections, sectionsMarkdown } from './sections.ts';

/**
 * The pure parts of showing a post: the list excerpt, dates, and the BlogPosting structured data. No bindings, so each
 * rule is unit-tested. Draft preview access lives in storefront/draftPreview.ts.
 */

/**
 * Which page of the list a request is for. `raw` is the `?page=` text: anything that is not a whole number of 1 or more
 * (missing, "abc", "0", "-3", "2.5") means page 1. A page past the last one is `outOfRange` (the route answers 404),
 * except that page 1 always exists, so a store with no posts still gets its empty-state page.
 */
export function paginate(
  total: number,
  raw: string | null | undefined,
  perPage: number,
): { page: number; totalPages: number; outOfRange: boolean } {
  const parsed = /^\d{1,6}$/.test(raw ?? '') ? Number(raw) : 1;
  const page = parsed >= 1 ? parsed : 1;
  const totalPages = Math.max(1, Math.ceil(total / perPage));
  return { page, totalPages, outOfRange: page > totalPages };
}

/** How much of a post's own text the list shows when it has no excerpt. */
export const LIST_EXCERPT_LENGTH = 160;

/** The list excerpt: the author's own, else the first words of the post's text. */
export function postExcerpt(post: Pick<PostSummary, 'excerpt' | 'fallback_sections'>): string {
  if (post.excerpt.trim() !== '') return post.excerpt.trim();
  if (post.fallback_sections === '') return '';
  return markdownExcerpt(sectionsMarkdown(postSections({ sections_json: post.fallback_sections })), LIST_EXCERPT_LENGTH);
}

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });

/** A stored UTC date as "March 5, 2026". Empty for a missing or unreadable one. */
export function formatPostDate(stored: string | null | undefined): string {
  if (!stored) return '';
  const date = new Date(`${stored.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? '' : dateFormat.format(date);
}

/** A stored UTC date as ISO 8601 ("2026-03-05T14:30:00Z"), for <time datetime> and structured data. */
export function isoDate(stored: string | null | undefined): string {
  if (!stored) return '';
  const date = new Date(`${stored.replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/**
 * The strip between a post's title and its sections: the date, then the cover image. The theme's content frame takes
 * `html` as already-safe markup, so every dynamic value is escaped here (the date text is built from a number, the cover
 * address and the alt text are escaped as attribute values). Empty when there is neither a date nor a cover.
 */
export function postHeaderHtml(input: { date: string | null; coverSrc: string | null; coverAlt: string }): string {
  const iso = isoDate(input.date);
  const text = formatPostDate(input.date);
  const parts: string[] = [];
  if (iso && text) parts.push(`<p class="post-date"><time datetime="${escapeHtml(iso)}">${escapeHtml(text)}</time></p>`);
  if (input.coverSrc) {
    parts.push(
      `<p class="post-cover"><img src="${escapeHtml(input.coverSrc)}" alt="${escapeHtml(input.coverAlt)}" loading="eager" decoding="async"></p>`,
    );
  }
  return parts.join('\n');
}

export interface BlogPostingInput {
  headline: string;
  description: string;
  /** The post's absolute address. */
  url: string;
  /** Absolute image address, or null. */
  image: string | null;
  datePublished: string | null;
  dateModified: string | null;
  storeName: string;
}

/**
 * schema.org BlogPosting for the post page, as a string to put in a `<script type="application/ld+json">`.
 * Every `<` is written as <: the headline and description are author text, and a `</script>` inside them must not be
 * able to close the tag. JSON.stringify already escapes quotes and control characters.
 */
export function blogPostingJsonLd(input: BlogPostingInput): string {
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: input.headline,
    description: input.description,
    mainEntityOfPage: { '@type': 'WebPage', '@id': input.url },
    url: input.url,
    author: { '@type': 'Organization', name: input.storeName },
    publisher: { '@type': 'Organization', name: input.storeName },
  };
  if (input.image) data.image = [input.image];
  const published = isoDate(input.datePublished);
  const modified = isoDate(input.dateModified);
  if (published) data.datePublished = published;
  if (modified || published) data.dateModified = modified || published;
  return JSON.stringify(data).replace(/</g, '\\u003c');
}
