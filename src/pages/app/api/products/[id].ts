import { tenantDb } from '../../../../features/tenant/context';
import type { APIRoute } from 'astro';
import {
  getProduct,
  getProductByPublicId,
  listProductImages,
  syncPrimaryImage,
  updateProduct,
  deleteProduct,
  setProductFile,
} from '../../../../features/products/db';
import { parseProductForm } from '../../../../features/products/form';
import { audit } from '../../../../features/auth/audit';
import { zonesRequireWeight } from '../../../../features/shipping/calculator';
import { shippingFor } from '../../../../features/shipping/effective';
import { getStoreSettings } from '../../../../features/settings/db';
import { uniqueSlug } from '../../../../features/products/slug';
import {
  setProductCategories,
  getCategoriesByPublicIds,
} from '../../../../features/categories/db';
import {
  applyVariantForm,
  validateVariantWeights,
  listVariants,
  listExtras,
} from '../../../../features/products/variants';
import { validateImage } from '../../../../features/products/image';
import { optimizeUpload } from '../../../../features/products/imageOptimize';
import { uploadMedia } from '../../../../features/media/upload';
import {
  attachMediaToProduct,
  replaceProductImageFromMedia,
} from '../../../../features/media/db';
import { getStorage, getFileStorage } from '../../../../features/storage';
import { uploadDigitalFile, validateDigitalFile } from '../../../../features/products/digitalFile.ts';
import { attachmentActive } from '../../../../features/digitalDelivery/rollout.ts';
import { indexProduct, unindexProduct } from '../../../../features/search';
import { parsePublicId } from '../../../../features/ids/publicId';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { adminPath } from '../../../../config/addressing';
import { hasItemSeoFields, readItemSeoForm } from '../../../../features/seo/itemForm';
import { stashSeoDraft } from '../../../../features/seo/draft';
import { saveItemSeo } from '../../../../features/seo/store';

export const prerender = false;

/**
 * The variants/extras editor submits public IDs (var_/xtra_ rows, pimg_ photo
 * choices) in its positionally-aligned arrays. applyVariantForm works on the
 * product's integer row ids, so translate IN PLACE here at the boundary —
 * internal writes stay integer. Returns an error for a reference that does not
 * belong to this product (a stale or tampered form), rather than guessing.
 */
async function resolveVariantFormIds(
  form: FormData,
  db: ReturnType<typeof tenantDb>,
  productId: number,
): Promise<string | null> {
  const variants = new Map(
    (await listVariants(db, productId, true)).map((v) => [v.public_id ?? '', v.id]),
  );
  const extras = new Map(
    (await listExtras(db, productId, true)).map((e) => [e.public_id ?? '', e.id]),
  );
  const images = new Map(
    (await listProductImages(db, productId)).map((i) => [i.public_id ?? '', i.id]),
  );

  const translate = (
    field: string,
    map: Map<string, number>,
    kind: 'variant' | 'extra' | 'productImage',
  ): boolean => {
    const values = form.getAll(field).map((v) => String(v));
    if (values.length === 0) return true;
    const out: string[] = [];
    for (const raw of values) {
      const value = raw.trim();
      if (!value) {
        out.push('');
        continue;
      }
      const parsed = parsePublicId(value, kind);
      const id = parsed ? map.get(parsed) : undefined;
      if (id === undefined) return false;
      out.push(String(id));
    }
    form.delete(field);
    for (const v of out) form.append(field, v);
    return true;
  };

  if (!translate('v_id', variants, 'variant') || !translate('v_remove', variants, 'variant')) {
    return 'One of the variants no longer exists — reload and try again.';
  }
  if (!translate('e_id', extras, 'extra') || !translate('e_remove', extras, 'extra')) {
    return 'One of the add-ons no longer exists — reload and try again.';
  }
  if (!translate('v_image', images, 'productImage')) {
    return 'One of the variant photos no longer exists — reload and try again.';
  }
  return null;
}

// POST /app/api/products/:id — update (with optional image replace), or delete
// when `_action=delete`. :id is the prod_ public ID; numeric ids are not accepted.
export const POST: APIRoute = async ({ request, params, redirect, locals, cookies }) => {
  const publicId = parsePublicId(params.id, 'product');
  const existing = publicId ? await getProductByPublicId(tenantDb(), publicId) : null;
  if (!publicId || !existing) return new Response('Not found', { status: 404 });
  const id = existing.id;

  const form = await request.formData();
  const storage = getStorage();

  const fail = (msg: string) =>
    redirect(adminPath(`/products/${publicId}/edit?error=${encodeURIComponent(msg)}`), 303);

  if (String(form.get('_action')) === 'delete') {
    // Removes the product and its image ASSOCIATIONS. The files stay in the
    // media library — they may be used by other products or pages, and the
    // library is the only place an object is deleted.
    try {
      await deleteProduct(tenantDb(), id);
    } catch (err) {
      console.error('Product delete failed:', err);
      return fail('This product could not be deleted. Try again in a moment.');
    }
    try {
      await unindexProduct(id); // no-op unless vector search is on
    } catch (err) {
      console.error('Search unindex (delete) failed:', err);
    }
    await audit(locals.admin, 'product_deleted', publicId, { name: existing.name }, request);
    await purgeCacheTags([CACHE_TAG.catalog, CACHE_TAG.product(publicId)]);
    return redirect(adminPath('/products?saved=deleted'), 303);
  }

  // The store's display unit, plus whether a blank weight would make this product
  // unsellable (every enabled zone prices by weight). Both come from settings the
  // request already loaded.
  // /app/api/* is not a "document" request, so the middleware does NOT load locals.settings here (see products.ts).
  const settings = locals.settings ?? (await getStoreSettings(tenantDb()));
  const weightUnit = settings.weightUnit;
  const parsed = parseProductForm(form, {
    unit: weightUnit,
    requireWeight: zonesRequireWeight(shippingFor(settings).config),
  });
  if ('error' in parsed) return fail(parsed.error);

  // "Search & sharing" fields, checked before ANY write. A refusal keeps what was typed (a short-lived cookie the edit
  // page reads) and shows the errors inline. A post without the block (another client) leaves the saved values alone.
  const seo = hasItemSeoFields(form) ? await readItemSeoForm(tenantDb(), form) : null;
  if (seo && !seo.ok) {
    stashSeoDraft(cookies, seo.draft);
    return fail('Nothing was saved. Fix the highlighted Search & sharing fields.');
  }

  // Weights are checked before ANY write. applyVariantForm runs last, after the
  // image, product, and category mutations — reporting the error from there left
  // a half-saved edit behind the failure page.
  const badWeight = validateVariantWeights(form, weightUnit);
  if (badWeight) return fail(badWeight);

  // Public-ID → row-id translation for the variants editor, before any write.
  const badReference = await resolveVariantFormIds(form, tenantDb(), id);
  if (badReference) return fail(badReference);

  // The uploaded key is NOT written to products.image_key here: that reference
  // would be unguarded, and the media row is deletable until something claims
  // it. The gallery claim below is guarded, and syncPrimaryImage then derives
  // products.image_key from it.
  const image_key = existing.image_key ?? null;
  let uploadedMediaId: number | null = null;
  const file = form.get('image');
  if (file instanceof File && file.size > 0) {
    const imgErr = validateImage(file);
    if (imgErr) return fail(imgErr);
    const media = await uploadMedia(tenantDb(), storage, await optimizeUpload(file), file.name);
    uploadedMediaId = media.id;
  }
  const deliverable = form.get('deliverable');
  if (attachmentActive() && deliverable instanceof File && deliverable.size > 0) {
    const fileError = validateDigitalFile(deliverable);
    if (fileError) return fail(fileError);
  }

  // Keep the slug stable on rename: use the form's slug field (pre-filled with
  // the current slug), falling back to the existing slug, then the name.
  const slugBase = String(form.get('slug') ?? '').trim() || existing.slug || parsed.data.name;
  const slug = await uniqueSlug(tenantDb(), slugBase, id);

  // Claim the image BEFORE committing anything else. A failed claim then aborts
  // with nothing written; doing it afterwards reported an image error while the
  // name, price, and stock edits had already been saved.
  if (uploadedMediaId !== null) {
    // Repoint the gallery row at the new media, guarded on that row still
    // existing. The replaced object is NOT deleted: it stays in the library,
    // where it may be reused or removed deliberately once nothing uses it.
    const claimed = image_key
      ? await replaceProductImageFromMedia(tenantDb(), id, image_key, uploadedMediaId)
      : false;
    if (!claimed) {
      // Either the product had no gallery row to repoint, or it did and the
      // media vanished. Attaching distinguishes the two and reports properly.
      const attached = await attachMediaToProduct(tenantDb(), id, uploadedMediaId);
      if (!attached.ok) return fail(attached.error);
    }
  }

  await updateProduct(tenantDb(), id, { ...parsed.data, image_key, slug });
  // The guarded write re-checks the share image against the library in the same statement.
  if (seo?.ok && (await saveItemSeo(tenantDb(), 'product', id, seo.value)) === 'image') {
    return fail('The share image is no longer in your media library. The rest was saved.');
  }
  // Price and stock edits are audited with before and after; other edits are logged without the numbers.
  const priceChanged = existing.price_cents !== parsed.data.price_cents;
  const stockChanged = existing.stock !== parsed.data.stock;
  await audit(
    locals.admin,
    stockChanged && !priceChanged ? 'stock_changed' : 'product_updated',
    publicId,
    {
      ...(priceChanged ? { price_cents: [existing.price_cents, parsed.data.price_cents] } : {}),
      ...(stockChanged ? { stock: [existing.stock, parsed.data.stock] } : {}),
    },
    request,
  );
  if (attachmentActive() && deliverable instanceof File && deliverable.size > 0) {
    await setProductFile(tenantDb(), id, await uploadDigitalFile(getFileStorage(), deliverable));
  } else if (attachmentActive() && form.get('remove_deliverable') != null) {
    await setProductFile(tenantDb(), id, null);
  }
  // products.image_key follows the gallery, so this runs after both.
  if (uploadedMediaId !== null) await syncPrimaryImage(tenantDb(), id);

  // Replace category links (empty set clears them). Membership arrives as cat_
  // public IDs and is resolved to row ids here at the boundary.
  const categoryPublicIds = form
    .getAll('category')
    .map((v) => parsePublicId(v, 'category'))
    .filter((v): v is string => v !== null);
  const categoryIds = (await getCategoriesByPublicIds(tenantDb(), categoryPublicIds)).map((c) => c.id);
  await setProductCategories(tenantDb(), id, categoryIds);

  // Variants + extras edited inline on the same form (no-op if none submitted).
  // A bad variant weight is reported rather than dropped: applyVariantForm
  // validates every weight before it writes anything.
  const variantResult = await applyVariantForm(tenantDb(), id, form, parsed.data.currency, weightUnit);
  if (variantResult.error) return fail(variantResult.error);

  // Re-embed for semantic search (no-op unless vector search is on).
  try {
    const updated = await getProduct(tenantDb(), id);
    if (updated) await indexProduct(updated);
  } catch (err) {
    console.error('Search index (update) failed:', err);
  }

  await purgeCacheTags([CACHE_TAG.catalog, CACHE_TAG.product(publicId)]);
  return redirect(adminPath('/products?saved=updated'), 303);
};
