import type { TenantDb } from '../tenant/tenantDb';
import type { SettingField, ThemeComponent, ThemeEntry } from '../../themes/types';
import type {
  BenefitsSectionModel,
  CategoriesSectionModel,
  HeroSectionModel,
  NewsletterSectionModel,
  ProductGridSectionModel,
  ReviewsSectionModel,
  RichTextSectionModel,
} from '../storefront/models';
import { buildProductCard, buildStorefrontImage, cardImageKeys } from '../storefront/productCard';
import { loadCardExtras } from '../storefront/cardExtras';
import { buildCategoryTile } from '../storefront/categoryTile';
import { getMediaByKey } from '../media/db';
import { getCategoryBySlug, listCategories, productsInCategory } from '../categories/db';
import { listProducts } from '../products/db';
import { orderByClause, parseStoreSortQuery } from '../products/sort';
import { addCacheTags, productCacheTags } from '../cache/tags';
import { renderMarkdown } from '../pages/markdown';
import { isAllowedLink } from './links';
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
  db: TenantDb;
  /** config.images.baseUrl */
  imageBaseUrl: string;
  currency: string;
  /** Response headers, so the products shown are cache-tagged for purging. */
  responseHeaders: Headers;
  /** Image delivery setting for product cards (theme images are always served as stored). */
  delivery: Parameters<typeof buildProductCard>[1]['delivery'];
  /** Pixel size per media key, so a text block's images reserve their space (content pages pass it; the home page has none). */
  imageDimensions?: Map<string, { width: number; height: number }>;
  /** Slug of the content page being rendered; absent on the home page. */
  pageSlug?: string;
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

/**
 * A button link as the shopper gets it: a path on the store, an anchor, or an https:, mailto: or tel: link (the same set
 * the editor accepts, links.ts). Anything else (javascript:, //host, data:) is dropped, whatever was stored.
 */
export function safeHref(value: string): string {
  const href = value.trim();
  if (href === '' || !isAllowedLink(href)) return '';
  if (href.startsWith('/') || href.startsWith('#')) return href;
  try {
    const url = new URL(href);
    return url.protocol === 'https:' ? url.href : href;
  } catch {
    return '';
  }
}

function heroModel(values: Record<string, ThemeSettingValue>, ctx: SectionContext): HeroSectionModel {
  const key = themeImageKey(values.image);
  const heading = str(values.heading);
  return {
    heading,
    subheading: str(values.subheading),
    eyebrow: str(values.eyebrow),
    image: key ? buildStorefrontImage(key, heading, { baseUrl: ctx.imageBaseUrl, priority: true }) : null,
    buttonLabel: str(values.button_label),
    buttonHref: safeHref(str(values.button_href)),
    // Only themes whose hero schema declares them (GFG) carry a second button; the others resolve to ''.
    secondaryLabel: str(values.secondary_label),
    secondaryHref: safeHref(str(values.secondary_href)),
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
  addCacheTags(ctx.responseHeaders, productCacheTags(products.map((product) => product.public_id), ctx.db.tenantId));
  const extras = await loadCardExtras(ctx.db, products.map((p) => p.id));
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
      }, extras.get(product.id)),
    ),
    buttonLabel: str(values.button_label),
    buttonHref: safeHref(str(values.button_href)),
  };
}

/** Top-level categories as tiles, each with its own image when that file is still in the library. */
async function categoriesModel(
  values: Record<string, ThemeSettingValue>,
  ctx: SectionContext,
): Promise<CategoriesSectionModel> {
  const limit = typeof values.limit === 'number' ? values.limit : 6;
  const top = (await listCategories(ctx.db)).filter((category) => category.parent_id == null).slice(0, limit);
  const media = await Promise.all(
    top.map((category) => (category.image_key ? getMediaByKey(ctx.db, category.image_key) : Promise.resolve(null))),
  );
  // Categories imported from Shopify often have no collection image. Use the first product photo so the tile is not a blank box.
  const fallbackKeys = await Promise.all(
    top.map(async (category, i) => {
      if (media[i]?.image_key) return null;
      const products = await productsInCategory(ctx.db, category.id, 12);
      const extras = await loadCardExtras(ctx.db, products.map((product) => product.id));
      for (const product of products) {
        const [key] = cardImageKeys(product.image_key, extras.get(product.id)?.galleryKeys);
        if (key) return key;
      }
      return null;
    }),
  );
  return {
    eyebrow: str(values.eyebrow),
    heading: str(values.heading),
    tiles: top.map((category, i) =>
      buildCategoryTile(
        {
          name: category.name,
          slug: category.slug,
          imageKey: media[i]?.image_key ?? fallbackKeys[i],
          imageAlt: category.image_alt,
          description: category.description,
        },
        { href: `/categories/${category.slug}`, baseUrl: ctx.imageBaseUrl, delivery: ctx.delivery },
      ),
    ),
  };
}

const BENEFIT_SLOTS = [1, 2, 3, 4];

/** Up to four selling points; a slot with neither a title nor a body is skipped. */
export function benefitsModel(values: Record<string, ThemeSettingValue>): BenefitsSectionModel {
  const items = BENEFIT_SLOTS.map((n) => ({
    icon: str(values[`icon_${n}`]),
    title: str(values[`title_${n}`]),
    body: str(values[`body_${n}`]),
  })).filter((item) => item.title !== '' || item.body !== '');
  return { items };
}

const REVIEW_SLOTS = [1, 2, 3];

/** Up to three real customer quotes. A slot without a quote is skipped, so an empty section renders nothing. */
export function reviewsModel(values: Record<string, ThemeSettingValue>): ReviewsSectionModel {
  const items = REVIEW_SLOTS.map((n) => {
    const rating = values[`rating_${n}`];
    return {
      quote: str(values[`quote_${n}`]).trim(),
      name: str(values[`name_${n}`]).trim(),
      role: str(values[`role_${n}`]).trim(),
      rating: typeof rating === 'number' ? Math.min(5, Math.max(1, Math.round(rating))) : 5,
    };
  }).filter((item) => item.quote !== '');
  return { eyebrow: str(values.eyebrow), heading: str(values.heading), items };
}

/** The form posts only to an https URL; anything else (including a root-relative path) means "no form". */
export function newsletterModel(values: Record<string, ThemeSettingValue>): NewsletterSectionModel {
  const action = safeHref(str(values.signup_action));
  return {
    heading: str(values.heading),
    text: str(values.text),
    placeholder: str(values.placeholder),
    buttonLabel: str(values.button_label),
    buttonHref: safeHref(str(values.button_href)),
    signupAction: action.startsWith('https://') ? action : '',
  };
}

function richTextModel(values: Record<string, ThemeSettingValue>, ctx: SectionContext): RichTextSectionModel {
  return {
    heading: str(values.heading),
    // Raw HTML in the Markdown is escaped, not parsed (renderMarkdown), so a stored body cannot inject script.
    html: renderMarkdown(str(values.body), { baseUrl: ctx.imageBaseUrl, dimensions: ctx.imageDimensions }),
    ...(ctx.pageSlug ? { pageSlug: ctx.pageSlug } : {}),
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
    if (section.type === 'hero') model = heroModel(values, ctx);
    else if (section.type === 'product-grid') model = await productGridModel(values, ctx);
    else if (section.type === 'rich-text') model = richTextModel(values, ctx);
    else if (section.type === 'categories') model = await categoriesModel(values, ctx);
    else if (section.type === 'benefits') model = benefitsModel(values);
    else if (section.type === 'reviews') model = reviewsModel(values);
    else if (section.type === 'newsletter') model = newsletterModel(values);
    else continue;
    out.push({ id: section.id, type: section.type, Component, model });
  }
  return out;
}
