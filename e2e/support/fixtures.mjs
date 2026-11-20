// The e2e test world: two stores, the people who administer them, and the SQL that creates them in the LOCAL pooled
// database (DB_POOL). Plain JS so both the Node server wrapper (start-server.mjs) and the TypeScript specs import it.
//
//   store A  "custom domain" style: its own hostname e2e-a.localhost (Chromium resolves *.localhost to loopback)
//   store B  slug-only: no hostname row, reached at /s/e2e-b on the platform host
//   one platform operator (PLATFORM_ADMINS in .dev.vars), one owner per store, and one owner of both stores
//   NO blog posts, so the "empty blog" behaviour is testable
export const PORT = 8787;
export const PLATFORM_HOST = `platform.localhost:${PORT}`;
export const PLATFORM_ORIGIN = `http://${PLATFORM_HOST}`;
export const OPERATOR = 'operator@tulid.test';

export const STORE_A = {
  slug: 'e2e-a',
  name: 'E2E Alpha Shop',
  host: `e2e-a.localhost:${PORT}`,
  origin: `http://e2e-a.localhost:${PORT}`,
  owner: 'owner-a@e2e.test',
  currency: 'usd',
};

export const STORE_B = {
  slug: 'e2e-b',
  name: 'E2E Bravo Shop',
  host: null,
  // A slug-only store is served from the platform host under /s/<slug>.
  origin: `${PLATFORM_ORIGIN}/s/e2e-b`,
  owner: 'owner-b@e2e.test',
  currency: 'usd',
};

/** Administers BOTH stores: the sign-in page must send one link per store and show nothing else. */
export const BOTH_OWNER = 'owner-both@e2e.test';

/** Products (name, slug, cents, stock, description). Store A also gets a long list so pagination has something to do. */
export const PRODUCTS = {
  a: [
    ['Alpha Mug', 'alpha-mug', 1200, 50, 'A sturdy ceramic mug sold by the Alpha shop.'],
    ['Alpha Poster', 'alpha-poster', 2500, 5, 'A large poster, only five left.'],
    ['Alpha Sticker', 'alpha-sticker', 300, 100, 'A single vinyl sticker.'],
  ],
  b: [
    ['Bravo Bell', 'bravo-bell', 4500, 10, 'A brass bell sold only by the Bravo shop.'],
    ['Bravo Compass', 'bravo-compass', 6400, 8, 'A pocket compass.'],
  ],
};

/** Categories without an image (the image case is created through the admin form in c5-categories.spec). */
export const CATEGORIES = {
  a: [
    ['Mugs', 'mugs', 'Everything you drink from.', ['alpha-mug']],
    ['Posters', 'posters', '', ['alpha-poster']],
  ],
  b: [['Bravo Things', 'bravo-things', '', ['bravo-bell', 'bravo-compass']]],
};

/** Pages. "About" has never been edited as sections, so it still renders from its Markdown body. */
export const PAGES = {
  a: [
    ['About', 'about', 'About the Alpha shop.\n\nWe make **mugs** and posters.', 1],
    ['Shipping policy', 'shipping-policy', 'We ship within three days.', 1],
    ['Legacy markdown', 'legacy-markdown', '# Old heading\n\nOld Markdown body that nobody has touched.', 1],
  ],
  b: [['About', 'about', 'About the Bravo shop.', 1]],
};

const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
const PUBLIC_ID = (prefix) => `${q(`${prefix}_`)} || lower(substr(hex(randomblob(10)),1,10))`;

function storeSql(key, store, hostname) {
  const t = q(store.slug);
  const sql = [];
  sql.push(
    `INSERT OR IGNORE INTO tenants (id, slug, name, status, shard, currency, theme_id, canonical_origin, created_at) VALUES (${t}, ${t}, ${q(store.name)}, 'active', 'DB_POOL', ${q(store.currency)}, 'essentials', ${q(hostname ? store.origin : PLATFORM_ORIGIN)}, '2026-11-12');`,
  );
  if (hostname) {
    sql.push(`INSERT OR IGNORE INTO tenant_hostnames (hostname, tenant_id, is_primary) VALUES (${q(hostname)}, ${t}, 1);`);
  }
  for (const [k, v] of [
    ['store_name', store.name],
    ['time_zone', 'UTC'],
    ['setup_complete', '1'],
  ]) {
    sql.push(`INSERT INTO settings (tenant_id, key, value) VALUES (${t}, ${q(k)}, ${q(v)}) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;`);
  }
  for (const [name, slug, cents, stock, description] of PRODUCTS[key]) {
    sql.push(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id) VALUES (${t}, ${q(name)}, ${q(slug)}, ${q(description)}, ${cents}, ${stock}, ${PUBLIC_ID('prod')});`,
    );
  }
  for (const [name, slug, , products] of CATEGORIES[key]) {
    sql.push(`INSERT INTO categories (tenant_id, name, slug, public_id) VALUES (${t}, ${q(name)}, ${q(slug)}, ${PUBLIC_ID('cat')});`);
    for (const product of products) {
      sql.push(
        `INSERT INTO product_categories (tenant_id, product_id, category_id) SELECT ${t}, p.id, c.id FROM products p JOIN categories c ON c.slug = ${q(slug)} AND c.tenant_id = ${t} WHERE p.tenant_id = ${t} AND p.slug = ${q(product)};`,
      );
    }
  }
  // The description is a separate column added by migration 0007; set it for the categories that have one.
  for (const [, slug, description] of CATEGORIES[key]) {
    if (description) sql.push(`UPDATE categories SET description = ${q(`<p>${description}</p>`)} WHERE tenant_id = ${t} AND slug = ${q(slug)};`);
  }
  for (const [title, slug, body, published] of PAGES[key]) {
    sql.push(
      `INSERT INTO pages (tenant_id, title, slug, body_markdown, published, public_id) VALUES (${t}, ${q(title)}, ${q(slug)}, ${q(body)}, ${published}, ${PUBLIC_ID('page')});`,
    );
  }
  // The live theme with a hero and a product grid on the home page (the same shape tools seed-alpha.sql uses).
  sql.push(
    `INSERT INTO theme_installs (tenant_id, id, theme_id, theme_version, name, role, settings_json, sections_json) VALUES (${t}, ${q(`ti_${store.slug}_live`)}, 'essentials', '1.0.0', 'Essentials', 'live', '{}', ${q(
      JSON.stringify([
        { id: 's_hero', type: 'hero', settings: { heading: store.name, subheading: 'End-to-end test store.', button_label: 'Shop now', button_href: '/products' } },
        { id: 's_grid', type: 'product-grid', settings: { eyebrow: 'Shop', heading: 'Featured', limit: 6 } },
      ]),
    )});`,
  );
  // A header menu, so the mobile menu exists and the "Blog" link has somewhere to appear next to.
  sql.push(
    `INSERT INTO menu_items (tenant_id, location, target_type, target_id, label, position, public_id) VALUES (${t}, 'header', 'home', NULL, 'Home', 0, ${PUBLIC_ID('nav')});`,
    `INSERT INTO menu_items (tenant_id, location, target_type, target_id, label, position, public_id) VALUES (${t}, 'header', 'catalog', NULL, 'Shop', 1, ${PUBLIC_ID('nav')});`,
  );
  return sql;
}

/** The two Playwright project names. auth.spec uses one set of sign-in accounts per project (see authAccount). */
export const PROJECTS = ['desktop', 'mobile'];

/**
 * A store sends at most ONE sign-in link per address per minute, so a test that asks for a link needs an address nobody
 * else has just used. auth.spec therefore signs in with these per-project accounts; the shared sessions used by every
 * other spec come from global-setup.ts (STORE_A.owner, STORE_B.owner, BOTH_OWNER).
 */
export const authAccount = (kind, project) => `auth-${kind}-${project}@e2e.test`;

/** Admin rows: each person exists as an active user, so sign-in can send them a link. The link itself still goes through the app. */
function adminSql() {
  const row = (slug, email, role) =>
    `INSERT INTO admin_users (tenant_id, email, role, status) VALUES (${q(slug)}, ${q(email)}, ${q(role)}, 'active');`;
  const rows = [
    row(STORE_A.slug, STORE_A.owner, 'owner'),
    row(STORE_B.slug, STORE_B.owner, 'owner'),
    row(STORE_A.slug, BOTH_OWNER, 'owner'),
    row(STORE_B.slug, BOTH_OWNER, 'owner'),
  ];
  for (const project of PROJECTS) {
    rows.push(
      row(STORE_A.slug, authAccount('a', project), 'owner'),
      row(STORE_B.slug, authAccount('b', project), 'owner'),
      row(STORE_B.slug, authAccount('bw', project), 'owner'),
      row(STORE_A.slug, authAccount('both', project), 'owner'),
      row(STORE_B.slug, authAccount('both', project), 'owner'),
    );
  }
  return rows;
}

/** The complete seed as one SQL script. Safe on a fresh database (the wrapper resets the database first). */
export function seedSql() {
  return [
    ...storeSql('a', STORE_A, 'e2e-a.localhost'),
    ...storeSql('b', STORE_B, null),
    ...adminSql(),
  ].join('\n');
}
