import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import {
  applyShopifyImport,
  htmlToMarkdown,
  parseCsv,
  parseShopifyCsv,
  type ImportDryRunSummary,
  type ImportedProduct,
} from './shopifyCsv';

const HEADERS = [
  'Handle',
  'Title',
  'Body (HTML)',
  'Status',
  'Published',
  'Option1 Name',
  'Option1 Value',
  'Option2 Name',
  'Option2 Value',
  'Option3 Name',
  'Option3 Value',
  'Variant SKU',
  'Variant Grams',
  'Variant Inventory Tracker',
  'Variant Inventory Policy',
  'Variant Inventory Qty',
  'Variant Price',
  'Variant Requires Shipping',
  'Variant Image',
  'Image Src',
  'Image Position',
  'Image Alt Text',
  'SEO Title',
  'SEO Description',
];

interface FixtureVariant {
  option1: string;
  option2?: string;
  price: string;
  grams: string;
  sku: string;
  tracker: string;
  policy: string;
  qty: string;
  imageSrc?: string;
  imagePos?: string;
  imageAlt?: string;
}

interface FixtureImage {
  src: string;
  pos: string;
  alt?: string;
}

interface FixtureProduct {
  handle: string;
  title: string;
  status?: string;
  published?: string;
  option1Name: string;
  option2Name?: string;
  seoTitle?: string;
  seoDescription?: string;
  variants: FixtureVariant[];
  extraImages?: FixtureImage[];
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

function toCsv(products: readonly FixtureProduct[]): string {
  const lines = [HEADERS.join(',')];
  for (const product of products) {
    product.variants.forEach((variant, index) => {
      const record: Record<string, string> = {
        Handle: product.handle,
        'Option1 Value': variant.option1,
        'Option2 Value': variant.option2 ?? '',
        'Variant SKU': variant.sku,
        'Variant Grams': variant.grams,
        'Variant Inventory Tracker': variant.tracker,
        'Variant Inventory Policy': variant.policy,
        'Variant Inventory Qty': variant.qty,
        'Variant Price': variant.price,
        'Image Src': variant.imageSrc ?? '',
        'Image Position': variant.imagePos ?? '',
        'Image Alt Text': variant.imageAlt ?? '',
      };
      if (index === 0) {
        record.Title = product.title;
        record.Status = product.status ?? '';
        record.Published = product.published ?? '';
        record['Option1 Name'] = product.option1Name;
        record['Option2 Name'] = product.option2Name ?? '';
        record['SEO Title'] = product.seoTitle ?? '';
        record['SEO Description'] = product.seoDescription ?? '';
      }
      lines.push(HEADERS.map((header) => csvEscape(record[header] ?? '')).join(','));
    });
    for (const image of product.extraImages ?? []) {
      lines.push(
        HEADERS.map((header) =>
          csvEscape(
            header === 'Handle'
              ? product.handle
              : header === 'Image Src'
                ? image.src
                : header === 'Image Position'
                  ? image.pos
                  : header === 'Image Alt Text'
                    ? image.alt ?? ''
                    : '',
          ),
        ).join(','),
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

function mustParse(csv: string): { products: ImportedProduct[]; summary: ImportDryRunSummary } {
  const result = parseShopifyCsv(csv);
  if (!result.ok) throw new Error(result.errors.map((error) => `${error.rowNumber}: ${error.message}`).join('\n'));
  return result;
}

function belt(): FixtureProduct {
  return {
    handle: 'lifting-belt-10mm',
    title: '10mm Lever Belt',
    status: 'active',
    option1Name: 'Color',
    option2Name: 'Specification',
    variants: [
      {
        option1: 'Black',
        option2: '105cm',
        price: '49.99',
        grams: '950',
        sku: 'GFG-BELT-BLK-105',
        tracker: '',
        policy: 'deny',
        qty: '0',
        imageSrc: 'https://cdn.shopify.com/belt-1.jpg',
        imagePos: '1',
        imageAlt: 'Front',
      },
      { option1: 'Black', option2: '120cm', price: '49.99', grams: '1020', sku: 'GFG-BELT-BLK-120', tracker: 'shopify', policy: 'continue', qty: '0' },
      { option1: 'Red', option2: '105cm', price: '54.99', grams: '950', sku: 'GFG-BELT-RED-105', tracker: 'shopify', policy: 'deny', qty: '12' },
      { option1: 'Red', option2: '120cm', price: '54.99', grams: '1020', sku: 'GFG-BELT-RED-120', tracker: 'shopify', policy: 'deny', qty: '-2' },
    ],
    extraImages: [
      { src: 'https://cdn.shopify.com/belt-3.jpg', pos: '3', alt: 'Detail' },
      { src: 'https://cdn.shopify.com/belt-2.jpg', pos: '2', alt: 'Side' },
    ],
  };
}

function sized(handle: string, title: string, count: number, status = 'active'): FixtureProduct {
  const sizes = ['XS', 'S', 'M', 'L', 'XL'].slice(0, count);
  return {
    handle,
    title,
    status,
    option1Name: 'Size',
    variants: sizes.map((size) => ({
      option1: size,
      price: '20.00',
      grams: '400',
      sku: `${handle}-${size}`,
      tracker: 'shopify',
      policy: 'deny',
      qty: '8',
      ...(size === sizes[0]
        ? { imageSrc: `https://cdn.shopify.com/${handle}.jpg`, imagePos: '1', imageAlt: title }
        : {}),
    })),
  };
}

/** 12 products, 40 variants, 14 images. Only the belt is untracked/continue (2) or two-option. Knee sleeves are draft. */
function gfgProducts(): FixtureProduct[] {
  return [
    belt(),
    sized('knee-sleeves-7mm', '7mm Knee Sleeves', 4, 'draft'),
    sized('wrist-wraps', 'Wrist Wraps', 4),
    sized('liquid-chalk', 'Liquid Chalk', 2),
    sized('resistance-bands', 'Resistance Bands', 5),
    sized('gym-bag', 'Gym Bag', 3),
    sized('lifting-straps', 'Lifting Straps', 3),
    sized('elbow-sleeves', 'Elbow Sleeves', 3),
    sized('squat-shoes', 'Squat Shoes', 4),
    sized('jump-rope', 'Jump Rope', 3),
    sized('grip-trainer', 'Grip Trainer', 2),
    sized('shaker-bottle', 'Shaker Bottle', 3),
  ];
}

describe('parseCsv', () => {
  it('strips a BOM, keeps quoted commas, quotes, and newlines, and drops trailing empty records', () => {
    const parsed = parseCsv('\uFEFFHandle,Body (HTML),Variant Price\r\n"belt-1","<p>10mm, ""Pro""\nBelt</p>",49.99\r\n\r\n');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.rowNumber).toBe(1);
    expect(parsed.rows[1]?.rowNumber).toBe(2);
    expect(parsed.rows[1]?.cells[1]).toBe('<p>10mm, "Pro"\nBelt</p>');
  });

  it('rejects an unclosed quote', () => {
    const parsed = parseCsv('Handle,Body (HTML),Variant Price\n"belt-1","<p>no end');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error).toContain('Row 2');
  });
});

describe('htmlToMarkdown', () => {
  it('turns a Shopify body into markdown and drops empty markup', () => {
    expect(htmlToMarkdown('<p>Built <strong>tough</strong> &amp; <em>light</em>.</p><ul><li>10mm</li><li>Lever</li></ul><script>alert(1)</script>')).toBe(
      'Built **tough** & *light*.\n\n- 10mm\n- Lever',
    );
    expect(htmlToMarkdown('<p>   </p>')).toBeNull();
  });
});

describe('parseShopifyCsv', () => {
  it('keeps a single Default Title row as a simple product', () => {
    const result = mustParse(
      toCsv([
        {
          handle: 'chalk-ball',
          title: 'Chalk Ball',
          option1Name: 'Title',
          variants: [{ option1: 'Default Title', price: '43.46', grams: '', sku: '', tracker: '', policy: 'deny', qty: '' }],
        },
      ]),
    );
    expect(result.products).toHaveLength(1);
    expect(result.products[0]?.variantLabel).toBeNull();
    expect(result.products[0]?.variants).toEqual([]);
    expect(result.products[0]?.priceCents).toBe(4346);
    expect(result.products[0]?.weightGrams).toBeNull();
    expect(result.products[0]?.stock).toBe(999);
    expect(result.summary.simpleProductCount).toBe(1);
    expect(result.summary.variantCount).toBe(0);
  });

  it('builds a two-option product, skips image-only rows, and applies stock rules', () => {
    const result = mustParse(toCsv([belt()]));
    const product = result.products[0];
    expect(product?.variantLabel).toBe('Color / Specification');
    expect(product?.variants).toHaveLength(4);
    expect(product?.variants.map((variant) => variant.label)).toEqual(['Black / 105cm', 'Black / 120cm', 'Red / 105cm', 'Red / 120cm']);
    expect(product?.variants.map((variant) => variant.stock)).toEqual([999, 999, 12, 0]);
    expect(product?.priceCents).toBe(4999);
    expect(product?.stock).toBe(2010);
    expect(product?.weightGrams).toBe(950);
    expect(product?.images).toHaveLength(3);
    expect(product?.images.map((image) => image.position)).toEqual([1, 2, 3]);
    expect(result.summary.twoOrMoreOptionCount).toBe(1);
  });

  it('reads Status, Published, and clamps SEO text', () => {
    const result = mustParse(
      toCsv([
        {
          handle: 'archived-item',
          title: 'Archived',
          status: 'archived',
          option1Name: 'Title',
          variants: [{ option1: 'Default Title', price: '10.00', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' }],
        },
        {
          handle: 'hidden-item',
          title: 'Hidden',
          published: 'false',
          option1Name: 'Title',
          variants: [{ option1: 'Default Title', price: '10.00', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' }],
        },
        {
          handle: 'seo-item',
          title: 'SEO',
          status: 'active',
          option1Name: 'Title',
          seoTitle: 'T'.repeat(85),
          seoDescription: 'D'.repeat(180),
          variants: [{ option1: 'Default Title', price: '10.00', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' }],
        },
      ]),
    );
    expect(result.products.find((product) => product.handle === 'archived-item')?.active).toBe(0);
    expect(result.products.find((product) => product.handle === 'hidden-item')?.active).toBe(0);
    const seo = result.products.find((product) => product.handle === 'seo-item');
    expect(seo?.metaTitle.length).toBeLessThanOrEqual(70);
    expect(seo?.metaTitle.endsWith('…')).toBe(true);
    expect(seo?.metaDescription.length).toBeLessThanOrEqual(160);
    expect(seo?.metaDescription.endsWith('…')).toBe(true);
  });

  it('reports validation errors on their 1-based CSV rows', () => {
    const csv = toCsv([
      {
        handle: 'belt',
        title: 'Belt',
        option1Name: 'Color',
        variants: [
          { option1: 'Black', price: '10.00', grams: '100', sku: 'A', tracker: 'shopify', policy: 'deny', qty: '1' },
          { option1: 'Blue', price: '$12.00', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' },
          { option1: 'Green', price: '-5', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' },
          { option1: 'Red', price: '', grams: '', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' },
          { option1: 'White', price: '10.00', grams: 'heavy', sku: '', tracker: 'shopify', policy: 'deny', qty: '1' },
          { option1: 'Black', price: '10.00', grams: '', sku: 'B', tracker: 'shopify', policy: 'deny', qty: '1' },
        ],
      },
    ]);
    const result = parseShopifyCsv(csv);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((error) => error.rowNumber)).toEqual([3, 4, 5, 6, 7]);
  });

  it('summarises a 12-product Go Fitness Gear shaped file', () => {
    const result = mustParse(toCsv(gfgProducts()));
    expect(result.summary).toEqual({
      productCount: 12,
      variantCount: 40,
      simpleProductCount: 0,
      multiVariantProductCount: 12,
      twoOrMoreOptionCount: 1,
      imageCount: 14,
      untrackedOrContinueVariantCount: 2,
      activeCount: 11,
      inactiveCount: 1,
    });
  });
});

describe('applyShopifyImport', () => {
  let d1: D1Database;
  let dispose: () => Promise<void>;

  beforeAll(async () => {
    const opened = await openPoolDb();
    d1 = opened.d1;
    dispose = opened.dispose;
  }, 120_000);

  afterAll(async () => {
    await dispose();
  });

  beforeEach(async () => {
    await d1.prepare('DELETE FROM product_variants').run();
    await d1.prepare('DELETE FROM products').run();
  });

  it('creates, re-imports in place, and deactivates a removed variant', { timeout: 120_000 }, async () => {
    const db = new TenantDb(d1, 'gfg');
    const first = mustParse(toCsv(gfgProducts()));
    const pass1 = await applyShopifyImport(db, first.products);
    expect(pass1).toEqual({ productsCreated: 12, productsUpdated: 0, variantsCreated: 40, variantsUpdated: 0, variantsDeactivated: 0, batchesRun: 12 });
    expect(await count(db, 'products')).toBe(12);
    expect(await count(db, 'product_variants')).toBe(40);
    const belt1 = await beltRow(db);
    const variant1 = await beltVariant(db, 'Black / 105cm');
    expect(belt1.variant_label).toBe('Color / Specification');
    expect(belt1.price_cents).toBe(4999);
    expect(belt1.stock).toBe(2010);
    expect(belt1.weight_grams).toBe(950);
    expect(variant1.label).toBe('Black / 105cm');
    expect(variant1.sku).toBe('GFG-BELT-BLK-105');

    const pass2 = await applyShopifyImport(db, first.products);
    expect(pass2).toEqual({ productsCreated: 0, productsUpdated: 12, variantsCreated: 0, variantsUpdated: 40, variantsDeactivated: 0, batchesRun: 12 });
    expect(await count(db, 'products')).toBe(12);
    expect(await count(db, 'product_variants')).toBe(40);
    expect((await beltRow(db)).public_id).toBe(belt1.public_id);
    expect((await beltVariant(db, 'Black / 105cm')).public_id).toBe(variant1.public_id);

    const edited = gfgProducts().map((product) => {
      if (product.handle !== 'lifting-belt-10mm') return product;
      return {
        ...product,
        variants: product.variants
          .filter((variant) => !(variant.option1 === 'Black' && variant.option2 === '120cm'))
          .map((variant) => (variant.option1 === 'Black' && variant.option2 === '105cm' ? { ...variant, price: '59.99' } : variant)),
      };
    });
    const third = mustParse(toCsv(edited));
    const pass3 = await applyShopifyImport(db, third.products);
    expect(pass3).toEqual({ productsCreated: 0, productsUpdated: 12, variantsCreated: 0, variantsUpdated: 39, variantsDeactivated: 1, batchesRun: 12 });
    const actives = await db.prepare('SELECT active FROM product_variants WHERE tenant_id = :tenant').all<{ active: number }>();
    expect(actives.results).toHaveLength(40);
    expect(actives.results.filter((row) => row.active === 1)).toHaveLength(39);
    expect(actives.results.filter((row) => row.active === 0)).toHaveLength(1);
    expect((await beltRow(db)).price_cents).toBe(5499);
    expect((await beltVariant(db, 'Black / 105cm')).price_cents).toBe(5999);
  });
});

async function count(db: TenantDb, table: 'products' | 'product_variants'): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = :tenant`).first<{ n: number }>();
  if (!row) throw new Error(`missing ${table} count`);
  return row.n;
}

interface BeltRow {
  public_id: string | null;
  variant_label: string | null;
  price_cents: number;
  stock: number;
  weight_grams: number | null;
}

async function beltRow(db: TenantDb): Promise<BeltRow> {
  const row = await db
    .prepare(
      'SELECT public_id, variant_label, price_cents, stock, weight_grams FROM products WHERE tenant_id = :tenant AND slug = ?',
    )
    .bind('lifting-belt-10mm')
    .first<BeltRow>();
  if (!row) throw new Error('missing lifting-belt-10mm');
  return row;
}

interface BeltVariantRow {
  public_id: string | null;
  label: string;
  sku: string | null;
  price_cents: number;
}

async function beltVariant(db: TenantDb, label: string): Promise<BeltVariantRow> {
  const row = await db
    .prepare(
      `SELECT public_id, label, sku, price_cents FROM product_variants
       WHERE tenant_id = :tenant AND label = ?
         AND product_id = (SELECT id FROM products WHERE tenant_id = :tenant AND slug = ?)`,
    )
    .bind(label, 'lifting-belt-10mm')
    .first<BeltVariantRow>();
  if (!row) throw new Error(`missing variant ${label}`);
  return row;
}
