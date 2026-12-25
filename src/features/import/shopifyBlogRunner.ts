import { createDraftPost, getPostBySlug } from '../blog/db';
import { savePost } from '../blog/save';
import { NEW_POST_SECTIONS, sectionsMarkdown, serializeSections } from '../blog/sections';
import { MAX_EXCERPT, toDbTime } from '../blog/validation';
import { createMediaRecord, getMediaByKey } from '../media/db';
import type { StorageProvider } from '../storage/provider';
import type { TenantDb } from '../tenant/tenantDb';
import {
  BLOG_FEED_FETCHES,
  BLOG_IMAGE_QUERIES,
  BLOG_MAX_IMAGES_PER_POST,
  BLOG_POST_QUERIES,
  RequestBudget,
  startCursor,
  type Cost,
  type ImportRange,
} from './budget';
import { htmlToMarkdown } from './shopifyCsv';
import {
  downloadImage,
  IMAGE_HOST_ERROR,
  imageHostAllowed,
  ORIGIN_ERROR,
  shopifyOriginAllowed,
  type FetchLike,
  type ImageIssue,
} from './shopifyRunner';

export const BLOG_HANDLE_ERROR = 'Blog handle must use only lowercase letters, numbers and hyphens.';
export const FEED_ERROR = 'Could not read the blog feed.';

const HANDLE = /^[a-z0-9-]+$/;
const IMG_TAG = /<img\b[^>]*>/gi;
const IMAGE_EXTS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif']);

export interface ShopifyBlogRunOptions {
  db: TenantDb;
  storage: Pick<StorageProvider, 'put'>;
  fetch: FetchLike;
  origin: string;
  /** Blog handle, default "guides". */
  blog?: string;
  dryRun: boolean;
  /** Apply only: the first feed entry to import (default 0; anything outside [0, entries] is 0). */
  start?: number;
}

interface BlogImage {
  src: string;
  alt: string;
}

export interface BlogEntry {
  title: string;
  /** Last path segment of the entry's alternate link, kept exactly as the post slug. */
  handle: string;
  /** toDbTime of <published>, or null when the feed has no usable date. */
  publishedAt: string | null;
  excerpt: string;
  /** <content> decoded once: real HTML. */
  html: string;
  images: BlogImage[];
  /** JSON backups can mark a post unpublished; Atom entries stay published. */
  status?: 'published' | 'draft';
}

export interface ShopifyBlogRunCounts {
  posts: number;
  imagesAllowed: number;
  imagesRefused: number;
  imagesCopied: number;
  imagesSkipped: number;
  postsCreated: number;
  postsUpdated: number;
}

export type ShopifyBlogRunResult =
  | {
      ok: true;
      dryRun: boolean;
      counts: ShopifyBlogRunCounts;
      imageIssues: ImageIssue[];
      postsWithoutCover: string[];
      existingSlugs: string[];
      warnings: string[];
      /** Feed entries this request covered. */
      range: ImportRange;
      /** The first entry not done, or null when the feed is finished. */
      next: number | null;
    }
  | { ok: false; error: string };

/** XML text decoded once (&amp; last, so "&amp;lt;" stays "&lt;"). */
function decodeOnce(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Inner text of the first <tag> in `block`: CDATA unwrapped as is, anything else decoded once. '' when absent. */
function elementText(block: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*?(?:/>|>([\\s\\S]*?)</${tag}>)`, 'i').exec(block);
  const raw = match?.[1] ?? '';
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  return cdata ? cdata[1] : decodeOnce(raw);
}

function attr(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag);
  return match ? (match[1] ?? match[2] ?? '') : null;
}

function plainText(html: string): string {
  return decodeOnce(html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function entryHandle(entry: string, origin: string): string {
  for (const link of entry.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = attr(link, 'rel') ?? 'alternate';
    const href = attr(link, 'href');
    if (rel !== 'alternate' || !href) continue;
    try {
      return new URL(decodeOnce(href), origin).pathname.split('/').filter(Boolean).pop() ?? '';
    } catch {
      return '';
    }
  }
  return '';
}

function entryImages(html: string): BlogImage[] {
  return (html.match(IMG_TAG) ?? []).map((tag) => {
    const src = decodeOnce(attr(tag, 'src') ?? '').trim();
    return { src: src.startsWith('//') ? `https:${src}` : src, alt: decodeOnce(attr(tag, 'alt') ?? '').trim() };
  });
}

function dbTime(text: string): string | null {
  const date = new Date(text.trim());
  return text.trim() && !Number.isNaN(date.getTime()) ? toDbTime(date) : null;
}

/** Atom <entry> elements as blog entries, with plain string code (Workers has no DOMParser). Entries without a usable handle are warned and skipped. */
export function parseBlogFeed(xml: string, origin: string, warnings: string[] = []): BlogEntry[] {
  const entries: BlogEntry[] = [];
  for (const match of xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
    const block = match[1];
    const title = plainText(elementText(block, 'title'));
    const handle = entryHandle(block, origin);
    if (!HANDLE.test(handle)) {
      warnings.push(`Skipped "${title || 'untitled'}": its link has no usable handle.`);
      continue;
    }
    const html = elementText(block, 'content');
    entries.push({
      title: title || handle,
      handle,
      publishedAt: dbTime(elementText(block, 'published')),
      excerpt: plainText(elementText(block, 'summary')).slice(0, MAX_EXCERPT).trimEnd(),
      html,
      images: entryImages(html),
    });
  }
  return entries;
}

/** blog/import/<handle>/<n>.<ext>, n counting from 1 in content order. */
export function blogImageKey(handle: string, n: number, src: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(new URL(src).pathname);
  const ext = match ? match[1].toLowerCase() : '';
  return `blog/import/${handle}/${n}.${IMAGE_EXTS.has(ext) ? ext : 'jpg'}`;
}

function fileName(src: string): string {
  return new URL(src).pathname.split('/').filter(Boolean).pop() ?? 'image';
}

function escapeAlt(alt: string): string {
  return alt.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/** Each <img> becomes a /images/<key> reference (extractMediaKeys reads that form), or nothing when it was not copied. */
function bodyMarkdown(entry: BlogEntry, keys: Array<string | null>): string {
  let index = 0;
  const html = entry.html
    .replace(/<iframe\b[^>]*src=["']([^"']+)["'][^>]*>[\s\S]*?<\/iframe>/gi, (_match, src: string) => {
      const href = src.startsWith('//') ? `https:${src}` : src;
      return `<p><a href="${href}">Watch the demo</a></p>`;
    })
    .replace(IMG_TAG, () => {
      const image = entry.images[index];
      const key = keys[index];
      index += 1;
      return key && image ? `<p>![${escapeAlt(image.alt)}](/images/${key})</p>` : '';
    });
  return htmlToMarkdown(html) ?? '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function articleNodes(raw: unknown): unknown[] {
  const root = asRecord(raw);
  if (!root) return [];
  if (Array.isArray(root.articles)) return root.articles;
  const data = asRecord(root.data);
  if (!data) return [];
  if (Array.isArray(data.articles)) return data.articles;
  const articles = asRecord(data.articles);
  if (articles && Array.isArray(articles.nodes)) return articles.nodes;
  if (articles && Array.isArray(articles.edges)) {
    return articles.edges.map((edge) => asRecord(edge)?.node).filter(Boolean);
  }
  const blogs = asRecord(data.blogs);
  const blogNodes = blogs && Array.isArray(blogs.nodes) ? blogs.nodes : [];
  const out: unknown[] = [];
  for (const blog of blogNodes) {
    const node = asRecord(blog);
    const nested = node ? asRecord(node.articles) : null;
    if (nested && Array.isArray(nested.nodes)) out.push(...nested.nodes);
  }
  return out;
}

/** Shopify Admin article JSON backups, including `{ articles: [...] }` and `{ data: { blogs: { nodes } } }`. */
export function parseArticlesJson(text: string, warnings: string[] = []): BlogEntry[] | { error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { error: 'Could not read the blog JSON.' };
  }
  const entries: BlogEntry[] = [];
  for (const item of articleNodes(raw)) {
    const article = asRecord(item);
    if (!article) continue;
    const handle = typeof article.handle === 'string' ? article.handle.trim() : '';
    const title = typeof article.title === 'string' ? article.title.trim() : handle;
    if (!HANDLE.test(handle)) {
      warnings.push(`Skipped "${title || 'untitled'}": its handle is not usable.`);
      continue;
    }
    const html = typeof article.body === 'string' ? article.body : '';
    const summary = typeof article.summary === 'string' ? article.summary : '';
    const images = entryImages(html);
    const cover = asRecord(article.image);
    const coverUrl = cover && typeof cover.url === 'string' ? cover.url.trim() : '';
    if (coverUrl && !images.some((image) => image.src === coverUrl)) {
      images.unshift({ src: coverUrl, alt: cover && typeof cover.altText === 'string' ? cover.altText : title });
    }
    const published = typeof article.publishedAt === 'string' ? article.publishedAt : '';
    entries.push({
      title: title || handle,
      handle,
      publishedAt: published ? dbTime(published) : null,
      excerpt: plainText(summary).slice(0, MAX_EXCERPT).trimEnd(),
      html,
      images,
      status: article.isPublished === false ? 'draft' : 'published',
    });
  }
  return entries;
}

interface BlogApplyOptions {
  db: TenantDb;
  storage: Pick<StorageProvider, 'put'>;
  fetch: FetchLike;
  dryRun: boolean;
  start?: number;
  feedFetches: number;
}

async function applyBlogEntries(
  entries: BlogEntry[],
  warnings: string[],
  options: BlogApplyOptions,
): Promise<Extract<ShopifyBlogRunResult, { ok: true }>> {
  const imageIssues: ImageIssue[] = [];
  const postsWithoutCover: string[] = [];
  const existingSlugs: string[] = [];
  const counts: ShopifyBlogRunCounts = {
    posts: entries.length,
    imagesAllowed: 0,
    imagesRefused: 0,
    imagesCopied: 0,
    imagesSkipped: 0,
    postsCreated: 0,
    postsUpdated: 0,
  };
  const { db, storage } = options;
  const total = entries.length;
  const from = options.dryRun ? 0 : startCursor(options.start, total);
  const budget = new RequestBudget({ queries: 0, fetches: options.feedFetches });
  let to = from;

  for (const entry of entries.slice(from)) {
    const allowed = entry.images.filter((image) => imageHostAllowed(image.src)).length;
    if (!options.dryRun) {
      const cost: Cost = { queries: BLOG_POST_QUERIES + BLOG_IMAGE_QUERIES * allowed, fetches: allowed };
      if (!budget.fits(cost)) break;
      budget.take(cost);
    }
    to += 1;
    if (allowed > BLOG_MAX_IMAGES_PER_POST) {
      warnings.push(
        `${entry.handle} has ${allowed} images; one request can copy at most ${BLOG_MAX_IMAGES_PER_POST}. Importing it may go over the Workers Free limit.`,
      );
    }

    const existing = await getPostBySlug(db, entry.handle);
    if (existing) existingSlugs.push(entry.handle);

    const keys: Array<string | null> = [];
    for (const [index, image] of entry.images.entries()) {
      if (!imageHostAllowed(image.src)) {
        imageIssues.push({ url: image.src, message: IMAGE_HOST_ERROR });
        counts.imagesRefused += 1;
        keys.push(null);
        continue;
      }
      counts.imagesAllowed += 1;
      const key = blogImageKey(entry.handle, index + 1, image.src);
      if (options.dryRun) {
        keys.push(key);
        continue;
      }
      if (await getMediaByKey(db, key)) {
        counts.imagesSkipped += 1;
        keys.push(key);
        continue;
      }
      const download = await downloadImage(options.fetch, image.src);
      if (!download.ok) {
        imageIssues.push({ url: image.src, message: download.message });
        counts.imagesRefused += 1;
        keys.push(null);
        continue;
      }
      await storage.put(key, download.data, download.contentType);
      await createMediaRecord(db, {
        image_key: key,
        original_name: fileName(image.src),
        mime_type: download.contentType,
        size_bytes: download.data.byteLength,
      });
      counts.imagesCopied += 1;
      keys.push(key);
    }

    const cover = keys.find((key) => key !== null) ?? '';
    if (!cover) postsWithoutCover.push(entry.handle);
    if (options.dryRun) continue;

    let post = existing;
    if (!post) {
      await createDraftPost(db, entry.title, entry.handle);
      post = await getPostBySlug(db, entry.handle);
      if (!post) {
        warnings.push(`Could not create ${entry.handle}.`);
        continue;
      }
      counts.postsCreated += 1;
    } else {
      counts.postsUpdated += 1;
    }

    const body = bodyMarkdown(entry, keys);
    const sections = NEW_POST_SECTIONS.map((section) => ({ ...section, settings: { ...section.settings, body } }));
    const saved = await savePost(db, post, {
      title: entry.title,
      slug: entry.handle,
      excerpt: entry.excerpt,
      coverImageKey: cover,
      text: sectionsMarkdown(sections),
      sections_json: serializeSections(sections),
      status: entry.status ?? 'published',
      publishedAt: entry.publishedAt,
    });
    if (saved.publishRefused) warnings.push(`${entry.handle} was saved but not published: media is missing.`);
  }

  return {
    ok: true,
    dryRun: options.dryRun,
    counts,
    imageIssues,
    postsWithoutCover,
    existingSlugs,
    warnings,
    range: { from, to, total },
    next: to < total ? to : null,
  };
}

/**
 * Shopify blog import from the shop's public Atom feed: copy allowed images into the media library, then create or update
 * one published post per entry (slug = the Shopify handle). dryRun reads only: no image fetch, no put, no writes.
 */
export async function runShopifyBlogImport(options: ShopifyBlogRunOptions): Promise<ShopifyBlogRunResult> {
  const origin = shopifyOriginAllowed(options.origin);
  if (!origin) return { ok: false, error: ORIGIN_ERROR };
  const blog = (options.blog ?? 'guides').trim() || 'guides';
  if (!HANDLE.test(blog)) return { ok: false, error: BLOG_HANDLE_ERROR };

  let xml: string;
  try {
    const res = await options.fetch(`${origin}/blogs/${blog}.atom`);
    if (!res.ok) return { ok: false, error: FEED_ERROR };
    xml = await res.text();
  } catch {
    return { ok: false, error: FEED_ERROR };
  }

  const warnings: string[] = [];
  const entries = parseBlogFeed(xml, origin, warnings);
  if (entries.length === 0) warnings.push('The feed has no entries.');
  return applyBlogEntries(entries, warnings, {
    db: options.db,
    storage: options.storage,
    fetch: options.fetch,
    dryRun: options.dryRun,
    start: options.start,
    feedFetches: BLOG_FEED_FETCHES,
  });
}

export interface ShopifyBlogJsonRunOptions {
  db: TenantDb;
  storage: Pick<StorageProvider, 'put'>;
  fetch: FetchLike;
  json: string;
  dryRun: boolean;
  start?: number;
}

/** Same write path as the Atom import, using a local Shopify Admin JSON backup instead of the closed store feed. */
export async function runShopifyBlogJsonImport(options: ShopifyBlogJsonRunOptions): Promise<ShopifyBlogRunResult> {
  const warnings: string[] = [];
  const parsed = parseArticlesJson(options.json, warnings);
  if (!Array.isArray(parsed)) return { ok: false, error: parsed.error };
  if (parsed.length === 0) warnings.push('The JSON has no articles.');
  return applyBlogEntries(parsed, warnings, {
    db: options.db,
    storage: options.storage,
    fetch: options.fetch,
    dryRun: options.dryRun,
    start: options.start,
    feedFetches: 0,
  });
}
