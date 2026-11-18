-- seed-demo.sql — 30 demo products across 6 categories (no images — they show the placeholder).
-- Demo data for ONE store of the pooled database. Re-runnable: every insert is
-- guarded so a second run is a no-op. Add product images later in Admin → Products.
--
-- Every statement names its store with the `:tenant` token, which tenantDb() swaps for
-- the store's id (src/features/tenant/scope.ts). It is NOT a bind parameter, so this file
-- cannot be run by `wrangler d1 execute`; src/features/seed/demo.ts is the only runner.
-- Keep it to one statement per `;`, no `;` inside a string, and comments on their own lines.

-- ── Categories ───────────────────────────────────────────────────────────────
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Apparel','apparel'         WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='apparel');
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Kitchen','kitchen'         WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='kitchen');
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Outdoors','outdoors'       WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='outdoors');
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Electronics','electronics' WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='electronics');
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Home & Living','home'      WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='home');
INSERT INTO categories (tenant_id, name, slug) SELECT :tenant, 'Stationery','stationery'   WHERE NOT EXISTS (SELECT 1 FROM categories WHERE tenant_id = :tenant AND slug='stationery');

-- ── Products (no images — Admin → Products can add them) ────────────────────
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Merino Wool Beanie','merino-wool-beanie','A soft, warm merino wool beanie that holds its shape.',3200,60
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='merino-wool-beanie');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Canvas Tote Bag','canvas-tote-bag','Heavyweight cotton canvas tote with reinforced straps.',2400,120
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='canvas-tote-bag');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Organic Cotton Tee','organic-cotton-tee','A breathable organic cotton t-shirt with a relaxed fit.',2800,90
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='organic-cotton-tee');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Linen Button-Up Shirt','linen-button-up-shirt','Lightweight linen shirt for warm days.',6800,40
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='linen-button-up-shirt');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Wool Crew Socks (3-Pack)','wool-crew-socks','Cushioned merino crew socks, three pairs.',2200,150
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='wool-crew-socks');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Cast Iron Skillet','cast-iron-skillet','Pre-seasoned 10-inch cast iron skillet.',4500,35
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='cast-iron-skillet');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Ceramic Pour-Over Coffee Set','pour-over-coffee-set','Ceramic dripper and carafe for pour-over coffee.',5400,25
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='pour-over-coffee-set');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Acacia Wood Cutting Board','acacia-cutting-board','End-grain acacia board that''s kind to knives.',3800,50
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='acacia-cutting-board');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Stainless Steel French Press','stainless-french-press','Double-wall steel French press, keeps coffee hot.',4200,30
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='stainless-french-press');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Matte Black Flatware Set','matte-flatware-set','16-piece matte black stainless flatware set.',7600,20
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='matte-flatware-set');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Insulated Water Bottle','insulated-water-bottle','Vacuum-insulated bottle: cold 24h, hot 12h.',3400,100
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='insulated-water-bottle');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Packable Down Jacket','packable-down-jacket','Ultralight down jacket that packs into its pocket.',12900,28
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='packable-down-jacket');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Trail Daypack 20L','trail-daypack','20-liter daypack with a hydration sleeve.',8900,22
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='trail-daypack');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Enamel Camp Mug','enamel-camp-mug','Classic speckled enamel mug for the trail.',1600,200
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='enamel-camp-mug');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Merino Hiking Socks','merino-hiking-socks','Cushioned merino hiking socks, blister-resistant.',2600,80
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='merino-hiking-socks');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Wireless Earbuds','wireless-earbuds','True wireless earbuds with a charging case.',9900,45
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='wireless-earbuds');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Bamboo Wireless Charger','bamboo-wireless-charger','Qi wireless charging pad with a bamboo top.',3900,60
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='bamboo-wireless-charger');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Mechanical Keyboard','mechanical-keyboard','Compact 75% mechanical keyboard, hot-swappable.',11900,18
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='mechanical-keyboard');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Portable Bluetooth Speaker','bluetooth-speaker','Pocket Bluetooth speaker, water-resistant.',7900,33
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='bluetooth-speaker');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'USB-C Desk Hub','usb-c-desk-hub','7-in-1 USB-C hub for laptops.',4900,40
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='usb-c-desk-hub');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Linen Throw Blanket','linen-throw-blanket','Stonewashed linen throw for the sofa.',7200,30
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='linen-throw-blanket');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Ceramic Table Lamp','ceramic-table-lamp','Hand-glazed ceramic lamp with a linen shade.',8800,15
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='ceramic-table-lamp');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Scented Soy Candle','soy-candle','Hand-poured soy candle, cedar and amber.',2400,110
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='soy-candle');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Woven Seagrass Basket','seagrass-basket','Handwoven seagrass storage basket.',4400,25
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='seagrass-basket');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Stoneware Plant Pot','stoneware-plant-pot','Matte stoneware planter with drainage.',2900,70
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='stoneware-plant-pot');

INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Leather Bound Notebook','leather-notebook','Full-grain leather notebook, refillable.',2800,90
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='leather-notebook');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Brass Fountain Pen','brass-fountain-pen','Solid brass fountain pen with a fine nib.',5800,35
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='brass-fountain-pen');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Recycled Sticky Notes Set','sticky-notes-set','Recycled paper sticky notes, six pads.',1200,200
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='sticky-notes-set');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Walnut Desk Organizer','walnut-desk-organizer','Walnut organizer for pens and clips.',5200,24
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='walnut-desk-organizer');
INSERT INTO products (tenant_id, name, slug, description, price_cents, stock)
SELECT :tenant, 'Linen Hardcover Journal','linen-hardcover-journal','Linen-wrapped hardcover journal, dotted pages.',3400,65
WHERE NOT EXISTS (SELECT 1 FROM products WHERE tenant_id = :tenant AND slug='linen-hardcover-journal');

-- ── Product ↔ category links ─────────────────────────────────────────────────
INSERT INTO product_categories (tenant_id, product_id, category_id)
SELECT :tenant, p.id, c.id FROM products p JOIN categories c ON c.tenant_id = :tenant
WHERE p.tenant_id = :tenant
AND c.slug = CASE p.slug
  WHEN 'merino-wool-beanie' THEN 'apparel'   WHEN 'canvas-tote-bag' THEN 'apparel'
  WHEN 'organic-cotton-tee' THEN 'apparel'   WHEN 'linen-button-up-shirt' THEN 'apparel'
  WHEN 'wool-crew-socks' THEN 'apparel'
  WHEN 'cast-iron-skillet' THEN 'kitchen'    WHEN 'pour-over-coffee-set' THEN 'kitchen'
  WHEN 'acacia-cutting-board' THEN 'kitchen' WHEN 'stainless-french-press' THEN 'kitchen'
  WHEN 'matte-flatware-set' THEN 'kitchen'
  WHEN 'insulated-water-bottle' THEN 'outdoors' WHEN 'packable-down-jacket' THEN 'outdoors'
  WHEN 'trail-daypack' THEN 'outdoors'       WHEN 'enamel-camp-mug' THEN 'outdoors'
  WHEN 'merino-hiking-socks' THEN 'outdoors'
  WHEN 'wireless-earbuds' THEN 'electronics' WHEN 'bamboo-wireless-charger' THEN 'electronics'
  WHEN 'mechanical-keyboard' THEN 'electronics' WHEN 'bluetooth-speaker' THEN 'electronics'
  WHEN 'usb-c-desk-hub' THEN 'electronics'
  WHEN 'linen-throw-blanket' THEN 'home'     WHEN 'ceramic-table-lamp' THEN 'home'
  WHEN 'soy-candle' THEN 'home'              WHEN 'seagrass-basket' THEN 'home'
  WHEN 'stoneware-plant-pot' THEN 'home'
  WHEN 'leather-notebook' THEN 'stationery'  WHEN 'brass-fountain-pen' THEN 'stationery'
  WHEN 'sticky-notes-set' THEN 'stationery'  WHEN 'walnut-desk-organizer' THEN 'stationery'
  WHEN 'linen-hardcover-journal' THEN 'stationery'
END
AND NOT EXISTS (SELECT 1 FROM product_categories pc WHERE pc.tenant_id = :tenant AND pc.product_id = p.id AND pc.category_id = c.id);

-- Fixture normalization: give every seeded row a valid public_id so the
-- public serializers (which refuse to emit rows without one) work out of the
-- box. Hex chars are a subset of the Crockford base32 alphabet, so
-- 10 hex chars is a valid token. Real production data is backfilled by
-- scripts/backfill-public-ids.mjs with the Web Crypto generator instead.
UPDATE products         SET public_id = 'prod_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_variants SET public_id = 'var_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_extras   SET public_id = 'xtra_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE categories       SET public_id = 'cat_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE pages            SET public_id = 'page_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE media            SET public_id = 'med_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE product_images   SET public_id = 'pimg_' || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
UPDATE menu_items       SET public_id = 'nav_'  || lower(substr(hex(randomblob(10)),1,10)) WHERE tenant_id = :tenant AND public_id IS NULL;
