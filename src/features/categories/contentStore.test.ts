import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AstroCookies } from 'astro';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { TenantDb } from '../tenant/tenantDb';
import { createMediaRecord, deleteMediaRecord, getMediaByKey } from '../media/db';
import { describeUsage, isUnused, mediaUsage, mediaUsageForIds, usageLinks } from '../media/usage';
import { createCategory, getCategory, getCategoryByPublicId, getCategoryBySlug, listCategories, type Category } from './db';
import { CONTENT_FIELDS, type CategoryContent } from './content';
import { checkCategoryImage, saveCategoryContent } from './contentStore';
import { hasCategoryContentFields, readCategoryContentForm } from './contentForm';
import { stashCategoryDraft, takeCategoryDraft } from './contentDraft';
import { categoryContentProps } from './contentEditor';

let pool: Awaited<ReturnType<typeof openPoolDb>>;
let alpha: TenantDb;
let beta: TenantDb;

beforeAll(async () => {
  pool = await openPoolDb();
  alpha = new TenantDb(pool.d1, 'alpha');
  beta = new TenantDb(pool.d1, 'beta');
});
afterAll(async () => {
  await pool?.dispose();
});
beforeEach(async () => {
  // Raw handle: test setup only.
  for (const table of ['categories', 'media']) {
    await pool.d1.prepare(`DELETE FROM ${table}`).run();
  }
});

const media = (db: TenantDb, key: string, o: { width?: number | null; height?: number | null } = {}) =>
  createMediaRecord(db, {
    image_key: key,
    original_name: key,
    mime_type: 'image/png',
    size_bytes: 1000,
    width: o.width === undefined ? 1600 : o.width,
    height: o.height === undefined ? 600 : o.height,
  });

const category = async (db: TenantDb, name: string): Promise<Category> => {
  const id = await createCategory(db, { name, slug: name.toLowerCase().replace(/\s+/g, '-'), parent_id: null });
  return (await getCategory(db, id))!;
};

const content = (o: Partial<CategoryContent> = {}): CategoryContent => ({
  imageKey: '',
  imageAlt: '',
  description: '',
  showBanner: true,
  ...o,
});

/** A cookie jar that stores what a browser would: URI-encoded, so the size measured is the real one. */
function fakeCookies() {
  const jar = new Map<string, string>();
  const cookies = {
    set: (name: string, value: string) => void jar.set(name, encodeURIComponent(value)),
    get: (name: string) => (jar.has(name) ? { value: decodeURIComponent(jar.get(name)!) } : undefined),
    delete: (name: string) => void jar.delete(name),
  };
  return { cookies: cookies as unknown as AstroCookies, jar };
}

const formOf = (fields: Record<string, string>): FormData => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
};

describe('saving a category image and description', () => {
  it('starts empty with the banner on, then saves every field', async () => {
    const mugs = await category(alpha, 'Mugs');
    expect(mugs).toMatchObject({ image_key: null, image_alt: '', description: '', show_banner: 1 });

    await media(alpha, 'media/mugs.png');
    expect(
      await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/mugs.png', imageAlt: 'Blue mugs', description: '<p>Hand made.</p>', showBanner: false })),
    ).toBe('ok');
    expect(await getCategory(alpha, mugs.id)).toMatchObject({
      image_key: 'media/mugs.png',
      image_alt: 'Blue mugs',
      description: '<p>Hand made.</p>',
      show_banner: 0,
    });
  });

  it('clears the image (to NULL) and the text when they are emptied', async () => {
    const mugs = await category(alpha, 'Mugs');
    await media(alpha, 'media/mugs.png');
    await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/mugs.png', description: '<p>x</p>' }));
    expect(await saveCategoryContent(alpha, mugs.id, content())).toBe('ok');
    expect(await getCategory(alpha, mugs.id)).toMatchObject({ image_key: null, image_alt: '', description: '', show_banner: 1 });
  });

  it('leaves the name, slug, parent and search fields alone', async () => {
    const mugs = await category(alpha, 'Mugs');
    await alpha.prepare("UPDATE categories SET meta_title = 'Keep me', meta_description = 'Keep me too' WHERE tenant_id = :tenant AND id = ?").bind(mugs.id).run();
    await saveCategoryContent(alpha, mugs.id, content({ description: '<p>x</p>' }));
    expect(await getCategory(alpha, mugs.id)).toMatchObject({ name: 'Mugs', slug: 'mugs', parent_id: null, meta_title: 'Keep me', meta_description: 'Keep me too' });
  });

  it('refuses, writing nothing, an image deleted after the form was checked', async () => {
    const mugs = await category(alpha, 'Mugs');
    const file = await media(alpha, 'media/mugs.png');
    expect((await checkCategoryImage(alpha, 'media/mugs.png')).error).toBeNull();
    expect(await deleteMediaRecord(alpha, file.id)).toBe('media/mugs.png');
    expect(await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/mugs.png', description: '<p>x</p>' }))).toBe('image');
    expect(await getCategory(alpha, mugs.id)).toMatchObject({ image_key: null, description: '' });
  });

  it('warns about a narrow image without refusing it', async () => {
    await media(alpha, 'media/narrow.png', { width: 400, height: 400 });
    await media(alpha, 'media/wide.png');
    const narrow = await checkCategoryImage(alpha, 'media/narrow.png');
    expect(narrow.error).toBeNull();
    expect(narrow.warnings).toHaveLength(1);
    expect((await checkCategoryImage(alpha, 'media/wide.png')).warnings).toEqual([]);
    expect(await checkCategoryImage(alpha, '')).toEqual({ error: null, warnings: [], media: null });
  });
});

describe("one store's categories and media are out of reach of another", () => {
  it("store A cannot set store B's media on A's category, whatever the form checked first", async () => {
    const mine = await category(alpha, 'Mine');
    await media(beta, 'media/beta-only.png');

    expect(await saveCategoryContent(alpha, mine.id, content({ imageKey: 'media/beta-only.png', description: '<p>x</p>' }))).toBe('image');
    expect(await saveCategoryContent(alpha, mine.id, content({ imageKey: 'media/nothing.png' }))).toBe('image');
    // Nothing was written, not even the description that came with the bad image.
    expect(await getCategory(alpha, mine.id)).toMatchObject({ image_key: null, description: '' });

    expect((await checkCategoryImage(alpha, 'media/beta-only.png')).error).toMatch(/media library/);
    expect(await getMediaByKey(alpha, 'media/beta-only.png')).toBeNull();
  });

  it("the form check refuses B's media for A before anything is saved, and keeps what was typed", async () => {
    await media(beta, 'media/beta-only.png');
    const result = await readCategoryContentForm(
      alpha,
      formOf({ [CONTENT_FIELDS.image]: 'media/beta-only.png', [CONTENT_FIELDS.alt]: 'Typed alt', [CONTENT_FIELDS.description]: '<p>typed</p>' }),
    );
    expect(result.ok).toBe(false);
    expect(result.draft.errors.image).toMatch(/media library/);
    expect(result.draft.values).toMatchObject({ alt: 'Typed alt', description: '<p>typed</p>' });
  });

  it("store A cannot read or change B's categories", async () => {
    await category(alpha, 'Mine');
    const theirs = await category(beta, 'Theirs');
    await media(beta, 'media/theirs.png');
    expect(await saveCategoryContent(beta, theirs.id, content({ imageKey: 'media/theirs.png', imageAlt: 'Secret', description: '<p>Beta secret</p>' }))).toBe('ok');

    expect((await listCategories(alpha)).map((c) => c.name)).toEqual(['Mine']);
    expect(await getCategory(alpha, theirs.id)).toBeNull();
    expect(await getCategoryBySlug(alpha, 'theirs')).toBeNull();
    expect(await getCategoryByPublicId(alpha, theirs.public_id!)).toBeNull();

    // Writing B's row id through A's handle changes nothing, and says the category is not there.
    expect(await saveCategoryContent(alpha, theirs.id, content({ imageKey: '', description: '<p>HACKED</p>' }))).toBe('missing');
    expect(await getCategory(beta, theirs.id)).toMatchObject({ image_key: 'media/theirs.png', image_alt: 'Secret', description: '<p>Beta secret</p>' });

    // And the reverse: B sees only its own.
    expect((await listCategories(beta)).map((c) => c.name)).toEqual(['Theirs']);
  });
});

describe('the media library guard and usage list count category images', () => {
  it('refuses to delete an image a category uses, names the category, and allows it once released', async () => {
    const mugs = await category(alpha, 'Mugs');
    const file = await media(alpha, 'media/mugs.png');
    expect(isUnused(await mediaUsage(alpha, file.id))).toBe(true);

    await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/mugs.png' }));
    expect(await deleteMediaRecord(alpha, file.id)).toBeNull();

    const usage = await mediaUsage(alpha, file.id);
    expect(usage.categories).toEqual([{ id: mugs.id, public_id: mugs.public_id, name: 'Mugs' }]);
    expect(isUnused(usage)).toBe(false);
    expect(describeUsage(usage)).toBe('1 category (Mugs)');
    expect(usageLinks(usage)).toEqual([
      { href: `/app/categories/${mugs.public_id}/edit`, label: 'Mugs', kind: 'category', title: 'Edit the Mugs category' },
    ]);

    await saveCategoryContent(alpha, mugs.id, content());
    expect(isUnused((await mediaUsage(alpha, file.id)))).toBe(true);
    expect(await deleteMediaRecord(alpha, file.id)).toBe('media/mugs.png');
  });

  it('counts the image and the share image of a category separately, and lists several categories', async () => {
    const a = await category(alpha, 'Alpha cat');
    const b = await category(alpha, 'Beta cat');
    const file = await media(alpha, 'media/shared.png');
    await saveCategoryContent(alpha, a.id, content({ imageKey: 'media/shared.png' }));
    await saveCategoryContent(alpha, b.id, content({ imageKey: 'media/shared.png' }));
    await alpha.prepare("UPDATE categories SET share_image_key = 'media/shared.png' WHERE tenant_id = :tenant AND id = ?").bind(a.id).run();

    const usage = await mediaUsage(alpha, file.id);
    expect(usage.categories.map((c) => c.name)).toEqual(['Alpha cat', 'Beta cat']);
    expect(usage.seo).toHaveLength(1);
    expect(describeUsage(usage)).toBe('2 categories (Alpha cat, Beta cat) and search and sharing settings (Alpha cat)');
  });

  it("another store's category with the same file name does not hold this store's file", async () => {
    const mine = await media(alpha, 'media/same.png');
    await media(beta, 'media/same.png');
    const theirs = await category(beta, 'Theirs');
    await saveCategoryContent(beta, theirs.id, content({ imageKey: 'media/same.png' }));

    expect((await mediaUsage(alpha, mine.id)).categories).toEqual([]);
    expect(await deleteMediaRecord(alpha, mine.id)).toBe('media/same.png');
  });

  it('reports usage for a whole page of files in one go', async () => {
    const mugs = await category(alpha, 'Mugs');
    const used = await media(alpha, 'media/used.png');
    const free = await media(alpha, 'media/free.png');
    await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/used.png' }));
    const usage = await mediaUsageForIds(alpha, [used.id, free.id]);
    expect(usage.get(used.id)?.categories.map((c) => c.name)).toEqual(['Mugs']);
    expect(usage.get(free.id)?.categories).toEqual([]);
    expect(isUnused(usage.get(free.id)!)).toBe(true);
  });
});

describe('the form block', () => {
  it('is only read when the form carries it, so another client cannot wipe saved values', () => {
    expect(hasCategoryContentFields(formOf({ name: 'Mugs', seo_title: 'x' }))).toBe(false);
    expect(hasCategoryContentFields(formOf({ [CONTENT_FIELDS.image]: '' }))).toBe(true);
    expect(hasCategoryContentFields(formOf({ [CONTENT_FIELDS.description]: '<p>x</p>' }))).toBe(true);
  });

  it("reads a valid post: this store's image, cleaned text, and the banner checkbox", async () => {
    await media(alpha, 'media/mugs.png');
    const on = await readCategoryContentForm(
      alpha,
      formOf({
        [CONTENT_FIELDS.image]: 'media/mugs.png',
        [CONTENT_FIELDS.alt]: '  Blue mugs ',
        [CONTENT_FIELDS.description]: '<p onclick="x">Hi</p><script>bad()</script>',
        [CONTENT_FIELDS.banner]: 'on',
      }),
    );
    expect(on).toMatchObject({
      ok: true,
      value: { imageKey: 'media/mugs.png', imageAlt: 'Blue mugs', description: '<p>Hi</p>', showBanner: true },
    });

    // An unticked checkbox is simply absent from the post.
    const off = await readCategoryContentForm(alpha, formOf({ [CONTENT_FIELDS.image]: 'media/mugs.png' }));
    expect(off).toMatchObject({ ok: true, value: { showBanner: false } });
  });

  it('answers every problem at once, with the values to show again', async () => {
    const result = await readCategoryContentForm(
      alpha,
      formOf({ [CONTENT_FIELDS.alt]: 'a'.repeat(200), [CONTENT_FIELDS.description]: `<p>${'x'.repeat(2100)}</p>`, [CONTENT_FIELDS.banner]: 'on' }),
    );
    expect(result.ok).toBe(false);
    expect(Object.keys(result.draft.errors).sort()).toEqual(['description', 'imageAlt']);
    expect(result.draft.values.alt).toHaveLength(200);
    expect(result.draft.values.banner).toBe(true);
  });
});

describe('the draft kept across a refused save', () => {
  const draft = {
    values: { image: 'media/mugs.png', alt: 'Typed alt', description: '<p>Typed <strong>text</strong></p>', banner: true },
    errors: { imageAlt: 'Alt text can be up to 125 characters. This is 200.' },
  };

  it('is stashed once, read once, and cleared', () => {
    const { cookies, jar } = fakeCookies();
    stashCategoryDraft(cookies, draft);
    expect(takeCategoryDraft(cookies)).toEqual(draft);
    expect(jar.size).toBe(0);
    expect(takeCategoryDraft(cookies)).toBeNull();
  });

  it('keeps the banner choice off as well as on', () => {
    const { cookies } = fakeCookies();
    stashCategoryDraft(cookies, { ...draft, values: { ...draft.values, banner: false } });
    expect(takeCategoryDraft(cookies)?.values.banner).toBe(false);
  });

  it('fits in a browser cookie however long the description, keeping the start of it', () => {
    const { cookies, jar } = fakeCookies();
    const long = `<p>${'<b>x</b> & <i>y</i> '.repeat(500)}</p>`;
    stashCategoryDraft(cookies, { values: { ...draft.values, description: long }, errors: draft.errors });
    expect(jar.get('category_draft')!.length).toBeLessThanOrEqual(3200);
    const back = takeCategoryDraft(cookies)!;
    expect(back.errors).toEqual(draft.errors);
    expect(back.values.description.length).toBeGreaterThan(100);
    expect(long.startsWith(back.values.description)).toBe(true);
  });

  it('treats a malformed cookie as no draft', () => {
    const { cookies } = fakeCookies();
    (cookies as unknown as { set: (n: string, v: string) => void }).set('category_draft', '{not json');
    expect(takeCategoryDraft(cookies)).toBeNull();
  });
});

describe("the edit page's props", () => {
  it('show the saved values, with the picture only when the file is in this store\'s library', async () => {
    const mugs = await category(alpha, 'Mugs');
    await media(alpha, 'media/mugs.png', { width: 400, height: 400 });
    await saveCategoryContent(alpha, mugs.id, content({ imageKey: 'media/mugs.png', imageAlt: 'Blue mugs', description: '<p>Hand made.</p>', showBanner: false }));
    const saved = (await getCategory(alpha, mugs.id))!;

    const { cookies } = fakeCookies();
    const props = await categoryContentProps({ db: alpha, cookies, category: saved, imageBaseUrl: '' });
    expect(props).toMatchObject({
      imageKey: 'media/mugs.png',
      imageUrl: '/images/media/mugs.png',
      imageAlt: 'Blue mugs',
      description: '<p>Hand made.</p>',
      showBanner: false,
      categoryName: 'Mugs',
      errors: {},
    });
    expect(props.imageWarnings).toHaveLength(1);

    // The same row read for store B shows no picture: B's library has no such file.
    const asBeta = await categoryContentProps({ db: beta, cookies, category: saved, imageBaseUrl: '' });
    expect(asBeta).toMatchObject({ imageKey: '', imageUrl: null });
  });

  it('show what was typed in a refused save, cleaned, with its errors, once', async () => {
    const mugs = await category(alpha, 'Mugs');
    const { cookies } = fakeCookies();
    stashCategoryDraft(cookies, {
      values: { image: '', alt: 'Typed alt', description: '<p>typed</p><script>bad()</script>', banner: true },
      errors: { description: 'Too long.' },
    });
    const props = await categoryContentProps({ db: alpha, cookies, category: mugs, imageBaseUrl: '' });
    expect(props).toMatchObject({ imageAlt: 'Typed alt', description: '<p>typed</p>', showBanner: true, errors: { description: 'Too long.' } });

    const again = await categoryContentProps({ db: alpha, cookies, category: mugs, imageBaseUrl: '' });
    expect(again).toMatchObject({ imageAlt: '', description: '', errors: {} });
  });
});
