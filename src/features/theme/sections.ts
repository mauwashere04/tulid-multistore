import type { D1Database } from '@cloudflare/workers-types';
import type { SettingField, ThemeComponent, ThemeEntry } from '../../themes/types';
import type {
  HeroSectionModel,
  ProductGridSectionModel,
  RichTextSectionModel,
} from '../storefront/models';
import { buildProductCard, buildStorefrontImage } from '../storefront/productCard';
import { getCategoryBySlug, productsInCategory } from '../categories/db';
import { listProducts } from '../products/db';
import { orderByClause, parseStoreSortQuery } from '../products/sort';
import { addCacheTags, productCacheTags } from '../cache/tags';
import { renderMarkdown } from '../pages/markdown';
import { themeImageKey, type SectionInstance, type ThemeSettingValue, type ThemeSettings } from './installs';

/**
 * Turns a store's stored section list into things the page can render (tulid M2).
 *
 * The list is DATA (D1). Each entry names a section type the theme's manifest declares, plus that section's
 * settings. Rendering happens ONLY through the theme's compiled component for the type (the registry's `sections`
 * map); there is no template interpreter. For each section this module:
 *
 *   1. resolves every field of the manifest schema to a validated value (stored value, else the schema default),
 *   2. builds the section's storefront model (src/features/storefront/models.ts) from it, reading D1 where the
 *      section needs products,
 *   3. hands back the component and model.
 *
 * Section types need a builder here because the model is part of the storefront contract. A theme can restyle
 * and re-compose the types below freely; a theme that adds a NEW type needs a new builder in this file.
 */

export interface RenderedSection {
  id: string;
  type: string;
  Component: ThemeComponent;
  model: unknown;
}

export interface SectionContext {
  db: D1Database;
  /** config.images.baseUrl */
  imageBaseUrl: string;
  currency: string;
  /** Response headers, so the products shown are cache-tagged for purging. */
  responseHeaders: Headers;
  /** Image delivery setting for product cards (theme images are always served as stored). */
  delivery: Parameters<typeof buildProductCard>[1]['delivery'];
}

const CARD_SIZES = '(min-width: 1024px) 352px, calc(50vw - 36px)';
const MAX_TEXT = 200;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A validated value for one schema field, or the field's default when the stored value does not fit. */
export function resolveField(field: SettingField, stored: ThemeSettingValue | undefined): ThemeSettingValue {
  const fallback = field.default;
  switch (field.type) {
    case 'text':
      return typeof stored === 'string' ? stored.slice(0, MAX_TEXT) : fallback;
    case 'richtext':
      return typeof stored === 'string' ? stored : fallback;
    case 'image':
      return themeImageKey(stored) ?? (typeof fallback === 'string' ? fallback : null);
    case 'range': {
      if (typeof stored !== 'number' || !Number.isFinite(stored)) return fallback;
      return Math.min(field.max ?? stored, Math.max(field.min ?? stored, Math.round(stored)));
    }
    case 'select': {
      if (typeof stored !== 'string') return fallback;
      // Collections come from the store's own categories: the value is a slug, checked for shape here and for
      // existence where it is used.
      if (field.source === 'collections') return stored === '' || SLUG.test(stored) ? stored : fallback;
      return field.options?.some((option) => option.value === stored) ? stored : fallback;
    }
    case 'toggle':
      return typeof stored === 'boolean' ? stored : fallback;
    default:
      return fallback;
  }
}

/** Every schema field of a section resolved to a validated value. */
export function resolveSection(
  schema: SettingField[],
  settings: ThemeSettings,
): Record<string, ThemeSettingValue> {
  const out: Record<string, ThemeSettingValue> = {};
  for (const field of schema) {
    out[field.id] = resolveField(field, Object.hasOwn(settings, field.id) ? settings[field.id] : undefined);
  }
  return out;
}

const str = (value: ThemeSettingValue | undefined): string => (typeof value === 'string' ? value : '');

/** A button link: a root-relative path or an https URL. Anything else (javascript:, //host, data:) is dropped. */
export function safeHref(value: string): string {
  const href = value.trim();
  if (href.startsWith('/') && !href.startsWith('//') && !href.includes('\\')) return href;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

async function heroModel(values: Record<string, ThemeSettingValue>, ctx: SectionContext): Promise<HeroSectionModel> {
  const key = themeImageKey(values.image);
  const heading = str(values.heading);
  const image = key ? buildStorefrontImage(key, heading, { baseUrl: ctx.imageBaseUrl, priority: true }) : null;
  let tiles: HeroSectionModel['tiles'] = [];
  if (!image) {
    const slug = str(values.collection);
    const category = slug ? await getCategoryBySlug(ctx.db, slug) : null;
    const products = category
      ? await productsInCategory(ctx.db, category.id, 3, 0, orderByClause('newest', 'desc'))
      : await listProducts(ctx.db, 3, 0, orderByClause('newest', 'desc'));
    tiles = products.map((product) =>
      buildProductCard(product, {
        baseUrl: ctx.imageBaseUrl,
        delivery: ctx.delivery,
        currency: ctx.currency,
        sizes: CARD_SIZES,
        priority: false,
      }),
    );
  }
  return {
    heading,
    subheading: str(values.subheading),
    eyebrow: str(values.eyebrow),
    image,
    buttonLabel: str(values.button_label),
    buttonHref: safeHref(str(values.button_href)),
    button2Label: str(values.button2_label),
    button2Href: safeHref(str(values.button2_href)),
    tiles,
  };
}

async function productGridModel(
  values: Record<string, ThemeSettingValue>,
  ctx: SectionContext,
): Promise<ProductGridSectionModel> {
  const limit = typeof values.limit === 'number' ? values.limit : 6;
  const { sort, dir } = parseStoreSortQuery(null, null);
  const order = orderByClause(sort, dir);
  const slug = str(values.collection);
  const category = slug ? await getCategoryBySlug(ctx.db, slug) : null;
  // A slug that no longer exists falls back to all products rather than an empty, confusing section.
  const products = category
    ? await productsInCategory(ctx.db, category.id, limit, 0, order)
    : await listProducts(ctx.db, limit, 0, order);
  addCacheTags(ctx.responseHeaders, productCacheTags(products.map((product) => product.public_id)));
  return {
    eyebrow: str(values.eyebrow),
    heading: str(values.heading),
    products: products.map((product) =>
      buildProductCard(product, {
        baseUrl: ctx.imageBaseUrl,
        delivery: ctx.delivery,
        currency: ctx.currency,
        sizes: CARD_SIZES,
        priority: false,
      }),
    ),
  };
}

function richTextModel(values: Record<string, ThemeSettingValue>, ctx: SectionContext): RichTextSectionModel {
  return {
    heading: str(values.heading),
    // Raw HTML in the Markdown is escaped, not parsed (renderMarkdown), so a stored body cannot inject script.
    html: renderMarkdown(str(values.body), { baseUrl: ctx.imageBaseUrl }),
  };
}

/**
 * The sections to render, in order. Types the theme does not declare or has no component for are skipped, so a
 * store that points at a section its theme dropped still renders the rest.
 */
export async function loadSections(
  theme: ThemeEntry,
  sections: SectionInstance[],
  ctx: SectionContext,
): Promise<RenderedSection[]> {
  const out: RenderedSection[] = [];
  for (const section of sections) {
    const schema = theme.manifest.sections[section.type]?.schema;
    const Component = theme.sections[section.type];
    if (!schema || !Component) continue;
    const values = resolveSection(schema, section.settings);
    let model: unknown;
    if (section.type === 'hero') model = await heroModel(values, ctx);
    else if (section.type === 'product-grid') model = await productGridModel(values, ctx);
    else if (section.type === 'rich-text') model = richTextModel(values, ctx);
    else continue;
    out.push({ id: section.id, type: section.type, Component, model });
  }
  return out;
}
