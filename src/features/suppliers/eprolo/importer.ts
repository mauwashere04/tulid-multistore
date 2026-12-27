import type { TenantDb } from '../../tenant/tenantDb';
import type { StorageProvider } from '../../storage/provider';
import { createProduct } from '../../products/db';
import { uniqueSlug } from '../../products/slug';
import { setVariantLabel } from '../../products/variants';
import { setProductCategories } from '../../categories/db';
import { createMediaRecord, getMediaByKey } from '../../media/db';
import { withPublicId } from '../../ids/publicId';
import { downloadImage } from '../../import/shopifyRunner';
import { variantCostCents, variantLabel, type EproloProduct, type EproloVariant, type FetchLike } from './client';
import { findProductByExternalId, replaceProductLinks, type SupplierLinkInput } from './store';

/**
 * Import one EPROLO product into the store: product row, variants, gallery (copied into the media library, so the
 * store never hot-links the supplier's CDN), category, and the EPROLO links that make its orders pushable.
 * Pure apart from `db`, `storage` and `fetch`, which are parameters.
 */
export const MAX_IMPORT_IMAGES = 8;

export interface ImportOptions {
  db: TenantDb;
  storage: Pick<StorageProvider, 'put'>;
  fetch: FetchLike;
  product: EproloProduct;
  /** Retail = cost x (1 + markup/100). Ignored when fixedPriceCents is set. */
  markupPercent: number;
  fixedPriceCents: number | null;
  categoryId: number | null;
  active: boolean;
  currency: string;
}

export type ImportResult =
  | { kind: 'exists'; productId: number }
  | { kind: 'imported'; productId: number; variants: number; images: number; imageIssues: string[] };

/** Retail price in minor units from a supplier cost. Never below one minor unit. */
export function retailPriceCents(costCents: number, markupPercent: number, fixedPriceCents: number | null): number {
  if (fixedPriceCents != null && fixedPriceCents > 0) return Math.round(fixedPriceCents);
  const markup = Number.isFinite(markupPercent) ? Math.max(0, markupPercent) : 0;
  return Math.max(1, Math.round(costCents * (1 + markup / 100)));
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[ref.toLowerCase()] ?? whole;
  });
}

/** EPROLO's body_html as plain text (descriptions are stored as text, never as supplier HTML). */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return '';
  const text = html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 20000);
}

/** https only, and never a bare IP or a local name: the URL comes from a third party. */
export function safeImageUrl(src: string | null | undefined): string | null {
  if (!src) return null;
  const raw = src.trim().startsWith('//') ? `https:${src.trim()}` : src.trim().replace(/^http:\/\//i, 'https://');
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    if (!host.includes('.') || /^[\d.]+$/.test(host) || host.includes(':') || host.endsWith('.local') || host === 'localhost') {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };

interface SourceImage {
  src: string;
  eproloId: string | null;
}

function sourceImages(p: EproloProduct): SourceImage[] {
  const out: SourceImage[] = [];
  const seen = new Set<string>();
  const push = (src: string | null | undefined, eproloId: string | null) => {
    const url = safeImageUrl(src);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ src: url, eproloId });
  };
  push(p.imagefirst, null);
  for (const img of [...(p.imagelist ?? [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0))) push(img.src, String(img.id));
  return out.slice(0, MAX_IMPORT_IMAGES);
}

export async function importEproloProduct(o: ImportOptions): Promise<ImportResult> {
  const { db, product } = o;
  const existing = await findProductByExternalId(db, product.id);
  if (existing) return { kind: 'exists', productId: existing };

  const variants: EproloVariant[] = [...(product.variantlist ?? [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  const priced = variants.map((v) => {
    const cost = variantCostCents(v);
    return { v, cost, price: retailPriceCents(cost, o.markupPercent, o.fixedPriceCents) };
  });
  const prices = priced.map((p) => p.price);
  const basePrice = prices.length ? Math.min(...prices) : retailPriceCents(0, o.markupPercent, o.fixedPriceCents);
  const stock = variants.reduce((sum, v) => sum + Math.max(0, Number(v.inventory_quantity) || 0), 0);
  const weight = variants.find((v) => Number(v.weight) > 0)?.weight ?? null;

  // Images first: a failed download is reported, not fatal, and the product still imports.
  const imageIssues: string[] = [];
  const stored: Array<{ key: string; eproloId: string | null }> = [];
  for (const [i, img] of sourceImages(product).entries()) {
    const download = await downloadImage(o.fetch, img.src);
    if (!download.ok) {
      imageIssues.push(`${img.src}: ${download.message}`);
      continue;
    }
    const key = `products/eprolo/${product.id}/${i + 1}.${EXT[download.contentType] ?? 'jpg'}`;
    await o.storage.put(key, download.data, download.contentType);
    if (!(await getMediaByKey(db, key))) {
      await createMediaRecord(db, {
        image_key: key,
        original_name: `eprolo-${product.id}-${i + 1}.${EXT[download.contentType] ?? 'jpg'}`,
        mime_type: download.contentType,
        size_bytes: download.data.byteLength,
      });
    }
    stored.push({ key, eproloId: img.eproloId });
  }

  const name = decodeEntities(product.title || `EPROLO ${product.id}`).trim().slice(0, 200);
  const productId = await createProduct(db, {
    name,
    slug: await uniqueSlug(db, name),
    description: htmlToText(product.body_html) || null,
    price_cents: basePrice,
    currency: o.currency,
    image_key: stored[0]?.key ?? null,
    stock,
    active: o.active ? 1 : 0,
    weight_grams: weight != null ? Math.round(Number(weight)) : null,
    requires_shipping: 1,
  });

  const imageIdByEprolo = new Map<string, number>();
  for (const [position, img] of stored.entries()) {
    const row = await withPublicId('productImage', (publicId) =>
      db
        .prepare(
          `INSERT INTO product_images (tenant_id, product_id, image_key, position, alt, public_id)
           VALUES (:tenant, ?, ?, ?, ?, ?) RETURNING id`,
        )
        .bind(productId, img.key, position, name, publicId)
        .first<{ id: number }>(),
    );
    if (row && img.eproloId) imageIdByEprolo.set(img.eproloId, row.id);
  }

  const links: SupplierLinkInput[] = [];
  if (priced.length > 1) {
    const label = (product.optionlist ?? []).map((opt) => opt.name).filter(Boolean).join(' / ') || 'Option';
    await setVariantLabel(db, productId, label.slice(0, 60));
    for (const [position, { v, cost, price }] of priced.entries()) {
      const row = await withPublicId('variant', (publicId) =>
        db
          .prepare(
            `INSERT INTO product_variants
               (tenant_id, product_id, label, price_cents, stock, sku, image_id, position, weight_grams, public_id)
             VALUES (:tenant, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
          )
          .bind(
            productId,
            variantLabel(v).slice(0, 120),
            price,
            Math.max(0, Number(v.inventory_quantity) || 0),
            v.sku ?? null,
            (v.imagesid && imageIdByEprolo.get(String(v.imagesid))) || null,
            position,
            Number(v.weight) > 0 ? Math.round(Number(v.weight)) : null,
            publicId,
          )
          .first<{ id: number }>(),
      );
      if (row) {
        links.push({ productId, variantId: row.id, externalProductId: product.id, externalVariantId: v.id, externalSku: v.sku ?? null, costCents: cost });
      }
    }
  } else if (priced[0]) {
    const { v, cost } = priced[0];
    links.push({ productId, variantId: 0, externalProductId: product.id, externalVariantId: v.id, externalSku: v.sku ?? null, costCents: cost });
  } else {
    links.push({ productId, variantId: 0, externalProductId: product.id, externalVariantId: null, externalSku: null, costCents: null });
  }
  await replaceProductLinks(db, productId, links);
  if (o.categoryId) await setProductCategories(db, productId, [o.categoryId]);

  return { kind: 'imported', productId, variants: priced.length > 1 ? priced.length : 0, images: stored.length, imageIssues };
}
