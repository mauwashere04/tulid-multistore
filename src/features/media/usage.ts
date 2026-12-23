import type { TenantDb } from '../tenant/tenantDb';
import { adminPath } from '../../config/addressing';

/** Everywhere one media item is currently used. Empty everywhere = deletable. */
export interface MediaUsage {
  products: Array<{ id: number; public_id: string | null; name: string }>;
  pages: Array<{ id: number; public_id: string | null; title: string }>;
  /** Popups (Admin → Popups) that show this image. Their headings are the labels. */
  popups: Array<{ id: number; public_id: string; heading: string }>;
  /** Categories (Admin → a category → Image & description) that use this file as their image. */
  categories: Array<{ id: number; public_id: string | null; name: string }>;
  /** Search and sharing (Admin → SEO, and the "Search & sharing" block of a product, category or page): the store's
   *  default share image, its favicon, and items that use this file as their share image. */
  seo: SeoUsage[];
  /** Theme installs, LIVE and DRAFT, whose settings or sections hold this file (a hero banner, a logo, a section image). */
  themes: ThemeUsage[];
  logo: boolean;
}

export interface ThemeUsage {
  id: string;
  name: string;
  role: 'live' | 'draft';
}

export interface SeoUsage {
  kind: 'store-share-image' | 'favicon' | 'product' | 'category' | 'page';
  /** What to call it in a sentence: "Default share image", "Favicon", or the item's name. */
  label: string;
  /** The item's public ID; null for the two store-level settings. */
  public_id: string | null;
}

export function emptyUsage(): MediaUsage {
  return { products: [], pages: [], popups: [], categories: [], seo: [], themes: [], logo: false };
}

export function isUnused(usage: MediaUsage): boolean {
  return (
    usage.products.length === 0 &&
    usage.pages.length === 0 &&
    usage.popups.length === 0 &&
    usage.categories.length === 0 &&
    usage.seo.length === 0 &&
    usage.themes.length === 0 &&
    !usage.logo
  );
}

/**
 * Product usage reads BOTH sources the delete guard checks: the gallery and the
 * denormalized `products.image_key`. Reading only `product_images` would report
 * a primary-only image as unused, so the grid would offer a Delete button that
 * the guarded statement then refuses with 409.
 *
 * UNION (not UNION ALL) plus DISTINCT collapses duplicate gallery rows, which
 * existing databases are explicitly allowed to contain, so one product appears
 * once per media item rather than once per row.
 */
const PRODUCT_USAGE_SQL = `
  SELECT DISTINCT m.id AS media_id, p.id AS product_id, p.public_id AS product_public_id, p.name AS product_name
    FROM media m
    JOIN (
      SELECT product_id, image_key FROM product_images WHERE tenant_id = :tenant
      UNION
      SELECT id AS product_id, image_key FROM products WHERE tenant_id = :tenant AND image_key IS NOT NULL
    ) refs ON refs.image_key = m.image_key
    JOIN products p ON p.id = refs.product_id AND p.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY p.name`;

const PAGE_USAGE_SQL = `
  SELECT pm.media_id AS media_id, pg.id AS page_id, pg.public_id AS page_public_id, pg.title AS page_title
    FROM page_media pm
    JOIN pages pg ON pg.id = pm.page_id AND pg.tenant_id = :tenant
   WHERE pm.tenant_id = :tenant AND pm.media_id IN (%IDS%)
   ORDER BY pg.title`;

const POPUP_USAGE_SQL = `
  SELECT m.id AS media_id, pp.id AS popup_id, pp.public_id AS popup_public_id, pp.heading AS popup_heading
    FROM media m
    JOIN popups pp ON pp.image_key = m.image_key AND pp.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY pp.position, pp.id`;

const CATEGORY_USAGE_SQL = `
  SELECT m.id AS media_id, c.id AS category_id, c.public_id AS category_public_id, c.name AS category_name
    FROM media m
    JOIN categories c ON c.image_key = m.image_key AND c.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY c.name`;

// One statement per source, so each binds the page's ids once (D1 allows 100 bound values per statement).
const SEO_STORE_USAGE_SQL = `
  SELECT m.id AS media_id, s.key AS setting_key
    FROM media m
    JOIN settings s ON s.tenant_id = :tenant AND s.value = m.image_key AND s.key IN ('seo_share_image', 'seo_favicon')
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)`;

const SEO_PRODUCT_USAGE_SQL = `
  SELECT m.id AS media_id, p.public_id AS public_id, p.name AS label
    FROM media m
    JOIN products p ON p.share_image_key = m.image_key AND p.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY p.name`;

const SEO_CATEGORY_USAGE_SQL = `
  SELECT m.id AS media_id, c.public_id AS public_id, c.name AS label
    FROM media m
    JOIN categories c ON c.share_image_key = m.image_key AND c.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY c.name`;

const SEO_PAGE_USAGE_SQL = `
  SELECT m.id AS media_id, pg.public_id AS public_id, pg.title AS label
    FROM media m
    JOIN pages pg ON pg.share_image_key = m.image_key AND pg.tenant_id = :tenant
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY pg.title`;

/**
 * Theme images are stored as the key inside JSON (`"media/<file>"`), in the settings and in every section. Matching the
 * QUOTED key keeps `media/a.png` from matching `media/ba.png`; instr() is a plain substring test, so a key's `_`, `%`
 * or `.` need no LIKE escaping. A DRAFT counts: publishing it would otherwise point the live store at a deleted file.
 */
const THEME_USAGE_SQL = `
  SELECT m.id AS media_id, t.id AS install_id, t.name AS install_name, t.role AS install_role
    FROM media m
    JOIN theme_installs t ON t.tenant_id = :tenant
     AND (instr(t.settings_json, '"' || m.image_key || '"') > 0 OR instr(t.sections_json, '"' || m.image_key || '"') > 0)
   WHERE m.tenant_id = :tenant AND m.id IN (%IDS%)
   ORDER BY t.role, t.name`;

/**
 * Usage for a whole grid page in a bounded number of statements — never one
 * query per row. Ids are bound once per statement (48 parameters for a full
 * page) by joining through `media` rather than also binding a derived key list.
 */
export async function mediaUsageForIds(
  db: TenantDb,
  ids: number[],
): Promise<Map<number, MediaUsage>> {
  const usage = new Map<number, MediaUsage>();
  for (const id of ids) usage.set(id, emptyUsage());
  if (ids.length === 0) return usage;

  const placeholders = ids.map(() => '?').join(', ');
  const [products, pages, popups, categories, seoStore, seoProducts, seoCategories, seoPages, themes, logo] = await db.batch<
    Record<string, unknown>
  >([
    db.prepare(PRODUCT_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(PAGE_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(POPUP_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(CATEGORY_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(SEO_STORE_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(SEO_PRODUCT_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(SEO_CATEGORY_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(SEO_PAGE_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare(THEME_USAGE_SQL.replace('%IDS%', placeholders)).bind(...ids),
    db.prepare("SELECT value FROM settings WHERE tenant_id = :tenant AND key = 'logo_image_key'"),
  ]);

  for (const row of (products.results ?? []) as Array<{
    media_id: number;
    product_id: number;
    product_public_id: string | null;
    product_name: string;
  }>) {
    usage
      .get(row.media_id)
      ?.products.push({ id: row.product_id, public_id: row.product_public_id, name: row.product_name });
  }
  for (const row of (pages.results ?? []) as Array<{
    media_id: number;
    page_id: number;
    page_public_id: string | null;
    page_title: string;
  }>) {
    usage
      .get(row.media_id)
      ?.pages.push({ id: row.page_id, public_id: row.page_public_id, title: row.page_title });
  }

  for (const row of (popups.results ?? []) as Array<{
    media_id: number;
    popup_id: number;
    popup_public_id: string;
    popup_heading: string;
  }>) {
    usage
      .get(row.media_id)
      ?.popups.push({ id: row.popup_id, public_id: row.popup_public_id, heading: row.popup_heading });
  }

  for (const row of (categories.results ?? []) as Array<{
    media_id: number;
    category_id: number;
    category_public_id: string | null;
    category_name: string;
  }>) {
    usage
      .get(row.media_id)
      ?.categories.push({ id: row.category_id, public_id: row.category_public_id, name: row.category_name });
  }

  for (const row of (seoStore.results ?? []) as Array<{ media_id: number; setting_key: string }>) {
    usage.get(row.media_id)?.seo.push(
      row.setting_key === 'seo_favicon'
        ? { kind: 'favicon', label: 'Favicon', public_id: null }
        : { kind: 'store-share-image', label: 'Default share image', public_id: null },
    );
  }
  const seoItems: Array<[typeof seoProducts, SeoUsage['kind']]> = [
    [seoProducts, 'product'],
    [seoCategories, 'category'],
    [seoPages, 'page'],
  ];
  for (const [statement, kind] of seoItems) {
    for (const row of (statement.results ?? []) as Array<{ media_id: number; public_id: string | null; label: string }>) {
      usage.get(row.media_id)?.seo.push({ kind, label: row.label, public_id: row.public_id });
    }
  }

  for (const row of (themes.results ?? []) as Array<{
    media_id: number;
    install_id: string;
    install_name: string;
    install_role: 'live' | 'draft';
  }>) {
    usage.get(row.media_id)?.themes.push({ id: row.install_id, name: row.install_name, role: row.install_role });
  }

  const logoKey = ((logo.results ?? []) as Array<{ value: string }>)[0]?.value;
  if (logoKey) {
    // One extra lookup for the single logo key, not one per row.
    const row = await db
      .prepare('SELECT id FROM media WHERE tenant_id = :tenant AND image_key = ?')
      .bind(logoKey)
      .first<{ id: number }>();
    const entry = row ? usage.get(row.id) : undefined;
    if (entry) entry.logo = true;
  }

  return usage;
}

/** Detailed usage for one media item — deletion errors and single inspection. */
export async function mediaUsage(db: TenantDb, id: number): Promise<MediaUsage> {
  const map = await mediaUsageForIds(db, [id]);
  return map.get(id) ?? emptyUsage();
}

export interface UsageLink {
  href: string;
  label: string;
  kind: 'product' | 'page' | 'popup' | 'category' | 'seo' | 'theme' | 'logo';
  /** Tooltip. Per-kind rather than templated: "the logo that uses this image"
   *  reads wrong, because the logo IS the use rather than a thing having one. */
  title: string;
}

/**
 * Where a media item is used, as admin links. Deleting is refused while any of
 * these exist, so the answer to "why can't I remove this?" should be one click
 * away rather than a name the admin has to go hunting for.
 */
export function usageLinks(usage: MediaUsage): UsageLink[] {
  return [
    ...usage.products.map((p) => ({
      href: adminPath(`/products/${p.public_id}/edit`),
      label: p.name,
      kind: 'product' as const,
      title: `Edit ${p.name}`,
    })),
    ...usage.pages.map((p) => ({
      href: adminPath(`/pages/${p.public_id}/edit`),
      label: p.title,
      kind: 'page' as const,
      title: `Edit the ${p.title} page`,
    })),
    ...usage.popups.map((p) => ({
      href: adminPath(`/popups/${p.public_id}`),
      label: p.heading,
      kind: 'popup' as const,
      title: `Edit the ${p.heading} popup`,
    })),
    ...usage.categories.map((c) => ({
      href: adminPath(`/categories/${c.public_id}/edit`),
      label: c.name,
      kind: 'category' as const,
      title: `Edit the ${c.name} category`,
    })),
    ...usage.seo.map((s) => ({
      href: seoUsageHref(s),
      label: s.kind === 'product' || s.kind === 'category' || s.kind === 'page' ? `${s.label} (share image)` : s.label,
      kind: 'seo' as const,
      title: s.public_id ? `Edit ${s.label}` : 'Change this in SEO settings',
    })),
    ...usage.themes.map((t) => ({
      href: adminPath(t.role === 'draft' ? `/theme/editor?install=${encodeURIComponent(t.id)}` : '/theme'),
      label: t.role === 'draft' ? `${t.name} (draft theme)` : `${t.name} (live theme)`,
      kind: 'theme' as const,
      title: t.role === 'draft' ? `Edit the ${t.name} draft` : 'Open the theme',
    })),
    // The logo is a setting, not a row, so it links to where it is chosen.
    ...(usage.logo
      ? [
          {
            href: adminPath('/settings'),
            label: 'Store logo',
            kind: 'logo' as const,
            title: 'Change the logo in Settings',
          },
        ]
      : []),
  ];
}

/** Where an SEO use is edited: the store-level two on the SEO page, an item's share image on the item's own editor. */
function seoUsageHref(s: SeoUsage): string {
  if (!s.public_id) return adminPath('/seo');
  if (s.kind === 'product') return adminPath(`/products/${s.public_id}/edit`);
  if (s.kind === 'category') return adminPath(`/categories/${s.public_id}/edit`);
  return adminPath(`/pages/${s.public_id}/edit`);
}

/** Human-readable "why can't I delete this" message. */
export function describeUsage(usage: MediaUsage): string {
  const parts: string[] = [];
  if (usage.products.length > 0) {
    parts.push(
      `${usage.products.length} product${usage.products.length === 1 ? '' : 's'} (${usage.products
        .map((p) => p.name)
        .join(', ')})`,
    );
  }
  if (usage.pages.length > 0) {
    parts.push(
      `${usage.pages.length} page${usage.pages.length === 1 ? '' : 's'} (${usage.pages
        .map((p) => p.title)
        .join(', ')})`,
    );
  }
  if (usage.popups.length > 0) {
    parts.push(
      `${usage.popups.length} popup${usage.popups.length === 1 ? '' : 's'} (${usage.popups
        .map((p) => p.heading)
        .join(', ')})`,
    );
  }
  if (usage.categories.length > 0) {
    parts.push(
      `${usage.categories.length} categor${usage.categories.length === 1 ? 'y' : 'ies'} (${usage.categories
        .map((c) => c.name)
        .join(', ')})`,
    );
  }
  if (usage.seo.length > 0) {
    parts.push(`search and sharing settings (${usage.seo.map((s) => s.label).join(', ')})`);
  }
  if (usage.themes.length > 0) {
    parts.push(`theme${usage.themes.length === 1 ? '' : 's'} (${usage.themes.map((t) => `${t.name}, ${t.role}`).join('; ')})`);
  }
  if (usage.logo) parts.push('the store logo');
  return parts.join(' and ');
}
