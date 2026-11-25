import { generatePublicId, isPublicIdConflict } from '../ids/publicId';
import { toMinorUnits } from '../../money';
import { slugify } from '../products/slug';
import { clampText, DESCRIPTION_MAX, TITLE_MAX } from '../seo/seo';
import { MAX_WEIGHT_GRAMS } from '../shipping/weight';
import type { TenantDb } from '../tenant/tenantDb';

/** Blank inventory tracker, or a "continue" policy, sells without a real count. */
export const UNTRACKED_STOCK = 999;

export const REQUIRED_HEADERS = ['Handle', 'Title', 'Variant Price'] as const;

export interface ImportedImage {
  src: string;
  position: number;
  alt: string | null;
}

export interface ImportedVariant {
  label: string;
  priceCents: number;
  stock: number;
  sku: string | null;
  weightGrams: number | null;
  requiresShipping: number;
  position: number;
  variantImageSrc: string | null;
}

export interface ImportedProduct {
  handle: string;
  slug: string;
  name: string;
  description: string | null;
  priceCents: number;
  currency: string;
  stock: number;
  active: number;
  variantLabel: string | null;
  weightGrams: number | null;
  requiresShipping: number;
  metaTitle: string;
  metaDescription: string;
  images: ImportedImage[];
  variants: ImportedVariant[];
}

export interface ImportRowError {
  rowNumber: number;
  message: string;
}

export interface ImportDryRunSummary {
  productCount: number;
  variantCount: number;
  simpleProductCount: number;
  multiVariantProductCount: number;
  twoOrMoreOptionCount: number;
  imageCount: number;
  untrackedOrContinueVariantCount: number;
  activeCount: number;
  inactiveCount: number;
}

export type ShopifyParseResult =
  | { ok: true; products: ImportedProduct[]; summary: ImportDryRunSummary }
  | { ok: false; errors: ImportRowError[] };

export interface ImportApplyResult {
  productsCreated: number;
  productsUpdated: number;
  variantsCreated: number;
  variantsUpdated: number;
  variantsDeactivated: number;
  batchesRun: number;
}

interface CsvRow {
  rowNumber: number;
  cells: string[];
}

interface MappedRow {
  rowNumber: number;
  values: Record<string, string>;
}

interface ProductRow {
  id: number;
  slug: string;
  public_id: string | null;
  image_key: string | null;
}

interface VariantRow {
  id: number;
  product_id: number;
  label: string;
  sku: string | null;
}

interface SeenImage {
  src: string;
  position: number;
  alt: string | null;
  firstSeen: number;
}

interface VariantPlan {
  variant: ImportedVariant;
  existingId: number | null;
}

const DECIMAL = /^\d+(?:\.\d+)?$/;
const INTEGER = /^-?\d+$/;
const IMAGE_POSITION = /^[1-9]\d*$/;

/** RFC 4180. Row numbers count logical records, including a header as row 1. */
export function parseCsv(text: string): { ok: true; rows: CsvRow[] } | { ok: false; error: string } {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: CsvRow[] = [];
  let rowNumber = 1;
  let cells: string[] = [];
  let field = '';
  let mode: 'field' | 'quoted' | 'after' = 'field';

  const fail = (): { ok: false; error: string } => ({ ok: false, error: `Row ${rowNumber}: malformed CSV quote` });

  const pushRow = (): void => {
    const trailingEmpty = cells.length === 1 && cells[0] === '';
    if (!trailingEmpty) rows.push({ rowNumber, cells });
    cells = [];
    rowNumber += 1;
  };

  const pushField = (): void => {
    cells.push(field);
    field = '';
    mode = 'field';
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (mode === 'quoted') {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          mode = 'after';
        }
        continue;
      }
      field += char;
      continue;
    }
    if (mode === 'after') {
      if (char === ',') {
        pushField();
        continue;
      }
      if (char === '\n' || char === '\r') {
        if (char === '\r' && source[i + 1] === '\n') i += 1;
        pushField();
        pushRow();
        continue;
      }
      return fail();
    }
    if (char === '"') {
      if (field.length > 0) return fail();
      mode = 'quoted';
      continue;
    }
    if (char === ',') {
      pushField();
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i += 1;
      pushField();
      pushRow();
      continue;
    }
    field += char;
  }

  if (mode === 'quoted') return fail();
  if (mode === 'after' || field.length > 0 || cells.length > 0) {
    pushField();
    pushRow();
  }
  return { ok: true, rows };
}

/** Shopify Body (HTML) becomes Markdown because the storefront escapes raw HTML. */
export function htmlToMarkdown(html: string | null | undefined): string | null {
  if (html == null) return null;
  let text = html.trim();
  if (!text) return null;
  text = text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  for (let level = 1; level <= 6; level++) {
    text = text.replace(new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)</h${level}>`, 'gi'), (_match, inner: string) => {
      return `\n\n${'#'.repeat(level)} ${inner.trim()}\n\n`;
    });
  }
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(p|div)>/gi, '\n\n');
  text = text.replace(/<(p|div)\b[^>]*>/gi, '');
  text = text.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, '**$2**');
  text = text.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, '*$2*');
  text = text.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, '\n- $1');
  text = text.replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_match, url: string, label: string) => {
    if (url.startsWith('https://') || url.startsWith('http://') || url.startsWith('/')) return `[${label}](${url})`;
    return label;
  });
  text = text.replace(/<[^>]+>/g, '');
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'");
  text = text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n');
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  return text || null;
}

function field(row: MappedRow, name: string): string {
  return (row.values[name] ?? '').trim();
}

function imageOnly(row: MappedRow, first: boolean): boolean {
  if (first) return false;
  return (
    field(row, 'Variant Price') === '' &&
    field(row, 'Option1 Value') === '' &&
    field(row, 'Option2 Value') === '' &&
    field(row, 'Option3 Value') === '' &&
    field(row, 'Variant SKU') === '' &&
    field(row, 'Variant Grams') === '' &&
    field(row, 'Image Src') !== ''
  );
}

interface RowRead {
  priceCents: number;
  stock: number;
  sku: string | null;
  weightGrams: number | null;
  requiresShipping: number;
  variantImageSrc: string | null;
  untrackedOrContinue: boolean;
}

function readVariantNumbers(
  row: MappedRow,
  currency: string,
  errors: ImportRowError[],
): RowRead | null {
  const priceRaw = field(row, 'Variant Price');
  if (!DECIMAL.test(priceRaw)) {
    errors.push({ rowNumber: row.rowNumber, message: `Invalid Variant Price "${priceRaw}"` });
    return null;
  }
  const gramsRaw = field(row, 'Variant Grams');
  let weightGrams: number | null = null;
  if (gramsRaw !== '') {
    const grams = Number(gramsRaw);
    if (!DECIMAL.test(gramsRaw) || Math.round(grams) > MAX_WEIGHT_GRAMS) {
      errors.push({ rowNumber: row.rowNumber, message: `Invalid Variant Grams "${gramsRaw}"` });
      return null;
    }
    weightGrams = Math.round(grams);
  }
  const shipRaw = field(row, 'Variant Requires Shipping');
  const ship = shipRaw.toLowerCase();
  let requiresShipping: number;
  if (ship === 'false' || ship === '0') requiresShipping = 0;
  else if (ship === 'true' || ship === '1' || ship === '') requiresShipping = 1;
  else {
    errors.push({ rowNumber: row.rowNumber, message: `Invalid Variant Requires Shipping "${shipRaw}"` });
    return null;
  }
  const untracked = field(row, 'Variant Inventory Tracker') === '';
  const continuePolicy = field(row, 'Variant Inventory Policy').toLowerCase() === 'continue';
  let stock: number;
  if (untracked || continuePolicy) stock = UNTRACKED_STOCK;
  else {
    const qtyRaw = field(row, 'Variant Inventory Qty');
    const qty = qtyRaw === '' ? '0' : qtyRaw;
    if (!INTEGER.test(qty)) {
      errors.push({ rowNumber: row.rowNumber, message: `Invalid Variant Inventory Qty "${qtyRaw}"` });
      return null;
    }
    stock = Math.max(0, Number(qty));
  }
  const imageRaw = field(row, 'Variant Image');
  if (imageRaw !== '' && !imageRaw.startsWith('https://') && !imageRaw.startsWith('http://')) {
    errors.push({ rowNumber: row.rowNumber, message: `Invalid Variant Image "${imageRaw}"` });
    return null;
  }
  return {
    priceCents: toMinorUnits(Number(priceRaw), currency),
    stock,
    sku: field(row, 'Variant SKU') || null,
    weightGrams,
    requiresShipping,
    variantImageSrc: imageRaw || null,
    untrackedOrContinue: untracked || continuePolicy,
  };
}

function addImage(row: MappedRow, images: SeenImage[], errors: ImportRowError[]): void {
  const src = field(row, 'Image Src');
  if (!src) return;
  if (!src.startsWith('https://') && !src.startsWith('http://')) {
    errors.push({ rowNumber: row.rowNumber, message: `Invalid Image Src "${src}"` });
    return;
  }
  const posRaw = field(row, 'Image Position');
  let position: number;
  if (posRaw === '') position = images.length + 1;
  else if (!IMAGE_POSITION.test(posRaw)) {
    errors.push({ rowNumber: row.rowNumber, message: `Invalid Image Position "${posRaw}"` });
    return;
  } else position = Number(posRaw);
  const alt = field(row, 'Image Alt Text') || null;
  const existing = images.find((image) => image.src === src);
  if (existing) {
    if (position < existing.position) existing.position = position;
    if (existing.alt == null && alt) existing.alt = alt;
    return;
  }
  images.push({ src, position, alt, firstSeen: images.length });
}

function finishImages(images: SeenImage[]): ImportedImage[] {
  return [...images]
    .sort((a, b) => a.position - b.position || a.firstSeen - b.firstSeen)
    .map((image) => ({ src: image.src, position: image.position, alt: image.alt }));
}

export function parseShopifyCsv(csvText: string, options?: { currency?: string }): ShopifyParseResult {
  const currency = (options?.currency ?? 'usd').trim().toLowerCase() || 'usd';
  const parsed = parseCsv(csvText);
  if (!parsed.ok) {
    const matched = /^Row (\d+): /.exec(parsed.error);
    return { ok: false, errors: [{ rowNumber: matched ? Number(matched[1]) : 1, message: parsed.error }] };
  }
  if (parsed.rows.length === 0) {
    return {
      ok: false,
      errors: REQUIRED_HEADERS.map((name) => ({ rowNumber: 1, message: `Missing required column "${name}"` })),
    };
  }
  const header = parsed.rows[0];
  const headerIndex = new Map<string, number>();
  header.cells.forEach((cell, index) => {
    const name = cell.trim();
    if (name && !headerIndex.has(name)) headerIndex.set(name, index);
  });
  const missing = REQUIRED_HEADERS.filter((name) => !headerIndex.has(name));
  if (missing.length > 0) {
    return { ok: false, errors: missing.map((name) => ({ rowNumber: 1, message: `Missing required column "${name}"` })) };
  }

  const mapped: MappedRow[] = parsed.rows.slice(1).map((row) => {
    const values: Record<string, string> = {};
    for (const [name, index] of headerIndex) values[name] = row.cells[index] ?? '';
    return { rowNumber: row.rowNumber, values };
  });

  const errors: ImportRowError[] = [];
  const groups: { handle: string; rows: MappedRow[] }[] = [];
  const byHandle = new Map<string, MappedRow[]>();
  for (const row of mapped) {
    const handle = field(row, 'Handle');
    if (!handle) {
      errors.push({ rowNumber: row.rowNumber, message: 'Missing Handle' });
      continue;
    }
    const existing = byHandle.get(handle);
    if (existing) existing.push(row);
    else {
      const rows = [row];
      byHandle.set(handle, rows);
      groups.push({ handle, rows });
    }
  }

  const products: ImportedProduct[] = [];
  const seenSlugs = new Map<string, string>();
  let untrackedOrContinueVariantCount = 0;

  for (const group of groups) {
    const before = errors.length;
    const slug = slugify(group.handle);
    const prior = seenSlugs.get(slug);
    if (prior != null && prior !== group.handle) {
      errors.push({ rowNumber: group.rows[0].rowNumber, message: `Duplicate Handle slug "${slug}"` });
      continue;
    }
    seenSlugs.set(slug, group.handle);
    const first = group.rows[0];
    const name = field(first, 'Title');
    if (!name) errors.push({ rowNumber: first.rowNumber, message: 'Missing Title' });

    const statusRaw = field(first, 'Status');
    const status = statusRaw.toLowerCase();
    let active = 1;
    if (status !== '') {
      if (status === 'active') active = 1;
      else if (status === 'draft' || status === 'archived') active = 0;
      else errors.push({ rowNumber: first.rowNumber, message: `Invalid Status "${statusRaw}"` });
    } else {
      const publishedRaw = field(first, 'Published');
      const published = publishedRaw.toLowerCase();
      if (published === 'false' || published === '0') active = 0;
      else if (published === 'true' || published === '1' || published === '') active = 1;
      else errors.push({ rowNumber: first.rowNumber, message: `Invalid Published "${publishedRaw}"` });
    }

    const optionNames = [field(first, 'Option1 Name'), field(first, 'Option2 Name'), field(first, 'Option3 Name')].filter(Boolean);
    const images: SeenImage[] = [];
    const variantRows: { row: MappedRow; read: RowRead }[] = [];
    for (let index = 0; index < group.rows.length; index++) {
      const row = group.rows[index];
      const beforeRow = errors.length;
      addImage(row, images, errors);
      if (imageOnly(row, index === 0)) continue;
      const read = readVariantNumbers(row, currency, errors);
      if (read && errors.length === beforeRow) variantRows.push({ row, read });
    }

    const simple =
      variantRows.length === 1 &&
      (optionNames.length === 0 ||
        (optionNames.length === 1 &&
          optionNames[0].toLowerCase() === 'title' &&
          field(variantRows[0].row, 'Option1 Value').toLowerCase() === 'default title'));

    let variantLabel: string | null = null;
    let variants: ImportedVariant[] = [];
    let priceCents = 0;
    let stock = 0;
    let weightGrams: number | null = null;
    let requiresShipping = 1;
    let untrackedHere = 0;

    if (simple && variantRows[0]) {
      const only = variantRows[0].read;
      priceCents = only.priceCents;
      stock = only.stock;
      weightGrams = only.weightGrams;
      requiresShipping = only.requiresShipping;
      if (only.untrackedOrContinue) untrackedHere += 1;
    } else if (!simple) {
      variantLabel = optionNames.length > 0 ? optionNames.join(' / ') : 'Option';
      const labels = new Set<string>();
      for (const entry of variantRows) {
        const values = [field(entry.row, 'Option1 Value'), field(entry.row, 'Option2 Value'), field(entry.row, 'Option3 Value')].filter(Boolean);
        if (values.length === 0) {
          errors.push({ rowNumber: entry.row.rowNumber, message: 'Missing option value' });
          continue;
        }
        const label = values.join(' / ');
        if (labels.has(label)) {
          errors.push({ rowNumber: entry.row.rowNumber, message: `Duplicate variant "${label}"` });
          continue;
        }
        labels.add(label);
        if (entry.read.untrackedOrContinue) untrackedHere += 1;
        variants.push({
          label,
          priceCents: entry.read.priceCents,
          stock: entry.read.stock,
          sku: entry.read.sku,
          weightGrams: entry.read.weightGrams,
          requiresShipping: entry.read.requiresShipping,
          position: variants.length,
          variantImageSrc: entry.read.variantImageSrc,
        });
      }
      if (variants.length > 0) {
        priceCents = Math.min(...variants.map((variant) => variant.priceCents));
        stock = variants.reduce((sum, variant) => sum + variant.stock, 0);
        weightGrams = variants[0].weightGrams;
        requiresShipping = variants.some((variant) => variant.requiresShipping === 1) ? 1 : 0;
      }
    }

    if (errors.length > before || !name) continue;
    untrackedOrContinueVariantCount += untrackedHere;
    products.push({
      handle: group.handle,
      slug,
      name,
      description: htmlToMarkdown(field(first, 'Body (HTML)')),
      priceCents,
      currency,
      stock,
      active,
      variantLabel,
      weightGrams,
      requiresShipping,
      metaTitle: clampText(field(first, 'SEO Title'), TITLE_MAX),
      metaDescription: clampText(field(first, 'SEO Description'), DESCRIPTION_MAX),
      images: finishImages(images),
      variants,
    });
  }

  if (errors.length > 0) {
    errors.sort((a, b) => a.rowNumber - b.rowNumber);
    return { ok: false, errors };
  }

  const summary: ImportDryRunSummary = {
    productCount: products.length,
    variantCount: products.reduce((sum, product) => sum + product.variants.length, 0),
    simpleProductCount: products.filter((product) => product.variants.length === 0).length,
    multiVariantProductCount: products.filter((product) => product.variants.length > 0).length,
    twoOrMoreOptionCount: products.filter((product) => (product.variantLabel ?? '').includes(' / ')).length,
    imageCount: products.reduce((sum, product) => sum + product.images.length, 0),
    untrackedOrContinueVariantCount,
    activeCount: products.filter((product) => product.active === 1).length,
    inactiveCount: products.filter((product) => product.active === 0).length,
  };
  return { ok: true, products, summary };
}

function matchVariants(product: ImportedProduct, pool: readonly VariantRow[]): { matches: VariantPlan[]; deactivateIds: number[] } {
  const used = new Set<number>();
  const matches: VariantPlan[] = [];
  for (const variant of product.variants) {
    let found = pool.find((row) => !used.has(row.id) && row.label === variant.label);
    if (!found && variant.sku !== null) found = pool.find((row) => !used.has(row.id) && row.sku === variant.sku);
    if (found) {
      used.add(found.id);
      matches.push({ variant, existingId: found.id });
    } else {
      matches.push({ variant, existingId: null });
    }
  }
  return { matches, deactivateIds: pool.filter((row) => !used.has(row.id)).map((row) => row.id) };
}

const PRODUCT_UPSERT = `INSERT INTO products (tenant_id, name, slug, description, price_cents, currency, image_key, stock, active, variant_label, weight_grams, requires_shipping, meta_title, meta_description, public_id)
 VALUES (:tenant, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
 ON CONFLICT (tenant_id, slug) DO UPDATE SET
   name = excluded.name,
   description = excluded.description,
   price_cents = excluded.price_cents,
   currency = excluded.currency,
   image_key = COALESCE(excluded.image_key, products.image_key),
   stock = excluded.stock,
   active = excluded.active,
   variant_label = excluded.variant_label,
   weight_grams = excluded.weight_grams,
   requires_shipping = excluded.requires_shipping,
   meta_title = excluded.meta_title,
   meta_description = excluded.meta_description`;

const VARIANT_UPDATE = `UPDATE product_variants
 SET label = ?, price_cents = ?, stock = ?, sku = ?, position = ?, active = 1, weight_grams = ?
 WHERE tenant_id = :tenant AND id = ?`;

const VARIANT_INSERT = `INSERT INTO product_variants (tenant_id, product_id, label, price_cents, stock, sku, position, active, weight_grams, public_id)
 VALUES (:tenant, (SELECT id FROM products WHERE tenant_id = :tenant AND slug = ?), ?, ?, ?, ?, ?, 1, ?, ?)`;

const VARIANT_DEACTIVATE = `UPDATE product_variants SET active = 0 WHERE tenant_id = :tenant AND id = ?`;

/** Upsert one product per D1 batch. Variants are updated in place; removed ones stay, with active = 0. */
export async function applyShopifyImport(
  db: TenantDb,
  products: readonly ImportedProduct[],
  options?: { imageKeysByUrl?: ReadonlyMap<string, string> },
): Promise<ImportApplyResult> {
  const result: ImportApplyResult = {
    productsCreated: 0,
    productsUpdated: 0,
    variantsCreated: 0,
    variantsUpdated: 0,
    variantsDeactivated: 0,
    batchesRun: 0,
  };
  const productList = await db
    .prepare('SELECT id, slug, public_id, image_key FROM products WHERE tenant_id = :tenant')
    .all<ProductRow>();
  const variantList = await db
    .prepare('SELECT id, product_id, label, sku FROM product_variants WHERE tenant_id = :tenant')
    .all<VariantRow>();
  const bySlug = new Map<string, ProductRow>();
  for (const row of productList.results) bySlug.set(row.slug, row);
  const variantsByProduct = new Map<number, VariantRow[]>();
  for (const row of variantList.results) {
    const list = variantsByProduct.get(row.product_id) ?? [];
    list.push(row);
    variantsByProduct.set(row.product_id, list);
  }

  for (const product of products) {
    const existing = bySlug.get(product.slug);
    const pool = existing ? variantsByProduct.get(existing.id) ?? [] : [];
    const plan = matchVariants(product, pool);
    const imageKey = options?.imageKeysByUrl?.get(product.images[0]?.src ?? '') ?? null;
    let applied = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const publicId = existing?.public_id ?? generatePublicId('product');
      const statements = [
        db
          .prepare(PRODUCT_UPSERT)
          .bind(
            product.name,
            product.slug,
            product.description,
            product.priceCents,
            product.currency,
            imageKey,
            product.stock,
            product.active,
            product.variantLabel,
            product.weightGrams,
            product.requiresShipping,
            product.metaTitle,
            product.metaDescription,
            publicId,
          ),
        ...plan.matches.map((match) =>
          match.existingId === null
            ? db
                .prepare(VARIANT_INSERT)
                .bind(
                  product.slug,
                  match.variant.label,
                  match.variant.priceCents,
                  match.variant.stock,
                  match.variant.sku,
                  match.variant.position,
                  match.variant.weightGrams,
                  generatePublicId('variant'),
                )
            : db
                .prepare(VARIANT_UPDATE)
                .bind(
                  match.variant.label,
                  match.variant.priceCents,
                  match.variant.stock,
                  match.variant.sku,
                  match.variant.position,
                  match.variant.weightGrams,
                  match.existingId,
                ),
        ),
        ...plan.deactivateIds.map((id) => db.prepare(VARIANT_DEACTIVATE).bind(id)),
      ];
      try {
        await db.batch(statements);
        applied = true;
        break;
      } catch (err) {
        if (!isPublicIdConflict(err) || attempt === 2) throw err;
      }
    }
    if (!applied) continue;
    if (existing) result.productsUpdated += 1;
    else result.productsCreated += 1;
    for (const match of plan.matches) {
      if (match.existingId === null) result.variantsCreated += 1;
      else result.variantsUpdated += 1;
    }
    result.variantsDeactivated += plan.deactivateIds.length;
    result.batchesRun += 1;
  }
  return result;
}
