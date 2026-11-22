import { readFileSync } from 'node:fs';
import { DEV_PASSWORD, hashPasswordSync, readPepper } from '../../tools/lib/password.mjs';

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
/** Documented local password for the operator and every seeded store owner. Not a common password. */
export { DEV_PASSWORD };
/** One operator address per Playwright project so a code request on desktop does not cool down mobile. */
export const operatorEmail = (project) => `operator-${project}@tulid.test`;

/** Fixed admin_users ids so a minted session's `u` matches the seeded row (credential_version is 1). */
export const USER_IDS = { a: 11, b: 12, bothA: 13, bothB: 14 };

export const STORE_A = {
  slug: 'e2e-a',
  name: 'E2E Alpha Shop',
  host: `e2e-a.localhost:${PORT}`,
  origin: `http://e2e-a.localhost:${PORT}`,
  owner: 'owner-a@e2e.test',
  userId: USER_IDS.a,
  currency: 'usd',
};

export const STORE_B = {
  slug: 'e2e-b',
  name: 'E2E Bravo Shop',
  host: null,
  // A slug-only store is served from the platform host under /s/<slug>.
  origin: `${PLATFORM_ORIGIN}/s/e2e-b`,
  owner: 'owner-b@e2e.test',
  userId: USER_IDS.b,
  currency: 'usd',
};

/**
 * Store B's catalog ids are fixed so isolation can name them without reading the admin HTML and without writing to B.
 * A and B are read-only: writer specs use their own stores.
 */
export const B_IDS = {
  product: 'prod_bbrav00001',
  page: 'page_babt000001',
  category: 'cat_bthngs0001',
  post: 'post_bpst000001',
  media: 'med_bmeda00001',
};

/** Administers BOTH stores: the sign-in page must send one link per store and show nothing else. */
export const BOTH_OWNER = 'owner-both@e2e.test';

/** Writer specs. Each one gets its own store per Playwright project, so desktop and mobile never share a row. */
export const WRITER_SPECS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'isolation'];

/** slug e2e-<spec>-<project>, host <slug>.localhost, owner owner-<spec>-<project>@e2e.test, fixed admin_users id. */
export function writerStore(spec, project) {
  const specIndex = WRITER_SPECS.indexOf(spec);
  const projectIndex = PROJECTS.indexOf(project);
  if (specIndex < 0 || projectIndex < 0) return null;
  const n = specIndex * PROJECTS.length + projectIndex + 1;
  const slug = `e2e-${spec}-${project}`;
  return {
    spec,
    project,
    slug,
    name: `E2E ${spec} ${project}`,
    host: `${slug}.localhost:${PORT}`,
    origin: `http://${slug}.localhost:${PORT}`,
    owner: `owner-${spec}-${project}@e2e.test`,
    userId: 1000 + n,
    currency: 'usd',
  };
}

export function writerStores() {
  return WRITER_SPECS.flatMap((spec) => PROJECTS.map((project) => writerStore(spec, project)));
}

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

function storeSql(key, store, hostname, fixed = {}) {
  const t = q(store.slug);
  const idFor = (prefix, slug) => (fixed[prefix]?.[slug] ? q(fixed[prefix][slug]) : PUBLIC_ID(prefix));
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
    ['accounts_enabled', '1'],
  ]) {
    sql.push(`INSERT INTO settings (tenant_id, key, value) VALUES (${t}, ${q(k)}, ${q(v)}) ON CONFLICT(tenant_id, key) DO UPDATE SET value = excluded.value;`);
  }
  for (const [name, slug, cents, stock, description] of PRODUCTS[key]) {
    sql.push(
      `INSERT INTO products (tenant_id, name, slug, description, price_cents, stock, public_id) VALUES (${t}, ${q(name)}, ${q(slug)}, ${q(description)}, ${cents}, ${stock}, ${idFor('prod', slug)});`,
    );
  }
  for (const [name, slug, , products] of CATEGORIES[key]) {
    sql.push(`INSERT INTO categories (tenant_id, name, slug, public_id) VALUES (${t}, ${q(name)}, ${q(slug)}, ${idFor('cat', slug)});`);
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
      `INSERT INTO pages (tenant_id, title, slug, body_markdown, published, public_id) VALUES (${t}, ${q(title)}, ${q(slug)}, ${q(body)}, ${published}, ${idFor('page', slug)});`,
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

/** Admin rows: each person exists as an active user, so sign-in can send them a link. Ids are fixed so minted sessions match. */
function adminSql() {
  const row = (id, slug, email, role) =>
    `INSERT INTO admin_users (id, tenant_id, email, role, status, credential_version) VALUES (${id}, ${q(slug)}, ${q(email)}, ${q(role)}, 'active', 1);`;
  const rows = [
    row(STORE_A.userId, STORE_A.slug, STORE_A.owner, 'owner'),
    row(STORE_B.userId, STORE_B.slug, STORE_B.owner, 'owner'),
    row(USER_IDS.bothA, STORE_A.slug, BOTH_OWNER, 'owner'),
    row(USER_IDS.bothB, STORE_B.slug, BOTH_OWNER, 'owner'),
  ];
  let authId = 201;
  for (const project of PROJECTS) {
    rows.push(
      row(authId++, STORE_A.slug, authAccount('a', project), 'owner'),
      row(authId++, STORE_B.slug, authAccount('b', project), 'owner'),
      row(authId++, STORE_B.slug, authAccount('bw', project), 'owner'),
      row(authId++, STORE_A.slug, authAccount('both', project), 'owner'),
      row(authId++, STORE_B.slug, authAccount('both', project), 'owner'),
    );
  }
  for (const store of writerStores()) rows.push(row(store.userId, store.slug, store.owner, 'owner'));
  return rows;
}

/** Password records for the operator and every seeded owner. must_set_password is 0: they can sign in with the password. */
function accountSql() {
  const pepper = readPepper(readFileSync(new URL('../../.dev.vars', import.meta.url), 'utf8'));
  const emails = [
    OPERATOR,
    ...PROJECTS.map((project) => operatorEmail(project)),
    STORE_A.owner,
    STORE_B.owner,
    BOTH_OWNER,
    ...PROJECTS.flatMap((project) => ['a', 'b', 'bw', 'both'].map((kind) => authAccount(kind, project))),
    ...writerStores().map((store) => store.owner),
  ];
  const seen = new Set();
  const rows = [];
  for (const email of emails) {
    const addr = email.toLowerCase();
    if (seen.has(addr)) continue;
    seen.add(addr);
    rows.push(
      `INSERT INTO auth_accounts (email, password_record, must_set_password) VALUES (${q(addr)}, ${q(hashPasswordSync(DEV_PASSWORD, pepper))}, 0);`,
    );
  }
  return rows;
}

/** Store B's isolation targets: one draft post and one media row, neither of which is on the public storefront. */
function storeBIsolationSql() {
  const t = q(STORE_B.slug);
  return [
    `INSERT INTO media (tenant_id, image_key, original_name, mime_type, size_bytes, width, height, public_id) VALUES (${t}, 'e2e/bravo.png', 'bravo.png', 'image/png', 64, 64, 64, ${q(B_IDS.media)});`,
    `INSERT INTO posts (tenant_id, public_id, title, slug, excerpt, sections_json, status) VALUES (${t}, ${q(B_IDS.post)}, 'Bravo only post', 'bravo-only-post', '', '[]', 'draft');`,
  ];
}

/** The complete seed as one SQL script. Safe on a fresh database (the wrapper resets the database first). */
export function seedSql() {
  const bFixed = {
    prod: { 'bravo-bell': B_IDS.product },
    cat: { 'bravo-things': B_IDS.category },
    page: { about: B_IDS.page },
  };
  return [
    ...storeSql('a', STORE_A, 'e2e-a.localhost'),
    ...storeSql('b', STORE_B, null, bFixed),
    ...storeBIsolationSql(),
    ...writerStores().flatMap((store) => storeSql('a', store, `${store.slug}.localhost`)),
    ...adminSql(),
    ...accountSql(),
  ].join('\n');
}
