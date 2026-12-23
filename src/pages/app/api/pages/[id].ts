import { tenantDb } from '../../../../features/tenant/context';
import type { APIRoute } from 'astro';
import { getConfig } from '../../../../config';
import { getPageByPublicId, deletePage } from '../../../../features/pages/db';
import { parsePageForm } from '../../../../features/pages/form';
import { uniquePageSlug } from '../../../../features/pages/slug';
import { savePageBody, saveWarning } from '../../../../features/pages/save';
import {
  PAGE_MAX_TEXT,
  pageSections,
  sectionsMarkdown,
  serializeSections,
} from '../../../../features/pages/sections';
import { parsePublicId } from '../../../../features/ids/publicId';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { adminPath } from '../../../../config/addressing';
import { hasItemSeoFields, readItemSeoForm } from '../../../../features/seo/itemForm';
import { stashSeoDraft } from '../../../../features/seo/draft';
import { saveItemSeo } from '../../../../features/seo/store';
import { listCategories } from '../../../../features/categories/db';
import { liveThemeId } from '../../../../features/theme/db';
import { parseOp, pickedKeys, readPageSectionsForm } from '../../../../features/theme/editor';
import { findMediaByKeys } from '../../../../features/media/db';
import { replyFromQuery, wantsJson } from '../../../../features/editor/contentReply';
import { THEME_IMAGE_PREFIX } from '../../../../features/theme/installs';
import { getStorage } from '../../../../features/storage';
import { mediaKeyFor, validateUpload } from '../../../../features/media/upload';
import { getTheme } from '../../../../themes/resolve';

export const prerender = false;

// Form field names that can carry an image: sec_<section>_<field> (a content page has no theme-wide settings).
const IMAGE_FIELD = /^sec_[A-Za-z0-9_-]{1,40}_[a-z][a-z0-9_]*$/;
const MAX_UPLOADS = 10;

// POST /app/api/pages/:id — save, or delete when `_action=delete`.
// :id is the page_ public ID; numeric row ids are not accepted.
//
// The page's content is its section list, edited with the same fields, validation and ops (`_op` = save | publish |
// add | remove:<id> | up:<id> | down:<id>) as the home page editor (features/theme/editor.ts).
export const POST: APIRoute = async ({ request, params, redirect, cookies, locals }) => {
  const publicId = parsePublicId(params.id, 'page');
  const existing = publicId ? await getPageByPublicId(tenantDb(), publicId) : null;
  if (!existing) return new Response('Not found', { status: 404 });
  const id = existing.id;

  const form = await request.formData();

  if (String(form.get('_action')) === 'delete') {
    // Drops the page and its media associations. The files stay in the library.
    await deletePage(tenantDb(), id);
    await purgeCacheTags([CACHE_TAG.shell]);
    return redirect(adminPath('/pages'), 303);
  }

  const op = parseOp(form);
  const jsonMode = wantsJson(request);
  const back = (query: string, extra?: { published?: boolean; slug?: string }) => {
    const target = adminPath(`/pages/${publicId}/edit${query}${op.kind === 'add' || op.kind === 'remove' || op.kind === 'move' ? '#sections' : ''}`);
    // The visual editor saves in the background and asks for JSON; a plain form post still gets the redirect.
    if (jsonMode) {
      return Response.json(replyFromQuery(query, adminPath(`/pages/${publicId}/edit${query.startsWith('?error') ? '' : '?saved=1'}`), extra), {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    return redirect(target, 303);
  };

  const parsed = parsePageForm(form);
  if ('error' in parsed) return back(`?error=${encodeURIComponent(parsed.error)}`);

  // "Search & sharing" fields, checked before ANY write (see the product route).
  const seo = hasItemSeoFields(form) ? await readItemSeoForm(tenantDb(), form) : null;
  if (seo && !seo.ok) {
    stashSeoDraft(cookies, seo.draft);
    return back(`?error=${encodeURIComponent('Nothing was saved. Fix the highlighted Search & sharing fields.')}`);
  }

  // Uploads first: a valid image goes under this store's theme/ prefix, exactly like a home page banner.
  const uploads = new Map<string, string | null>();
  let uploadError: string | null = null;
  for (const [name, value] of form.entries()) {
    if (!(value instanceof File) || value.size === 0 || !IMAGE_FIELD.test(name)) continue;
    if (uploads.size >= MAX_UPLOADS) break;
    const problem = validateUpload(value);
    if (problem) {
      uploadError = problem;
      continue;
    }
    const key = mediaKeyFor(value, THEME_IMAGE_PREFIX.replace(/\/$/, ''));
    await getStorage().put(key, await value.arrayBuffer(), value.type);
    uploads.set(name, key);
  }

  const db = tenantDb();
  const manifest = getTheme((await liveThemeId(db)) ?? locals.tenant?.themeId).manifest;
  const collections = new Set((await listCategories(db)).map((category) => category.slug));
  // Images chosen from the media library arrive as <field>__key; only keys that exist in this store are accepted.
  const picked = pickedKeys(form);
  const mediaKeys = new Set((picked.length ? await findMediaByKeys(db, picked) : []).map((item) => item.image_key));
  const { sections, rejected } = readPageSectionsForm(
    form,
    pageSections(existing),
    manifest,
    collections,
    uploads,
    op,
    PAGE_MAX_TEXT,
    mediaKeys,
  );
  const sections_json = serializeSections(sections);

  // An uploaded file that did not end up in the saved sections (a field the schema does not have) is deleted again.
  for (const key of uploads.values()) {
    if (key && !sections_json.includes(key)) await getStorage().delete(key).catch(() => {});
  }

  // Keep the slug stable on rename: the form pre-fills the current slug.
  const slugBase = parsed.data.slug || existing.slug || parsed.data.title;
  const slug = await uniquePageSlug(db, slugBase, id);

  const result = await savePageBody(
    db,
    existing,
    {
      ...parsed.data,
      slug,
      body_markdown: sectionsMarkdown(sections),
      sections_json,
      // "Save and publish" publishes; every other button keeps what the Published box says.
      published: op.kind === 'publish' ? 1 : parsed.data.published,
    },
    { baseUrl: getConfig().images.baseUrl },
  );

  if (seo?.ok && (await saveItemSeo(db, 'page', id, seo.value)) === 'image') {
    return back(`?error=${encodeURIComponent('The share image is no longer in your media library. The rest was saved.')}`);
  }

  await purgeCacheTags([CACHE_TAG.shell]);
  const warning = [
    saveWarning(result),
    ...rejected.map((label) => `${label} was not valid and was left unchanged.`),
    uploadError,
  ]
    .filter((message): message is string => !!message)
    .join(' ');
  return back(warning ? `?warning=${encodeURIComponent(warning)}` : '?saved=1', {
    published: (op.kind === 'publish' ? 1 : parsed.data.published) !== 0,
    slug,
  });
};
