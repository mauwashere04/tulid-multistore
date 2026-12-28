import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { getConfig } from '../../../../config';
import { toMinorUnits } from '../../../../money';
import { adminPath } from '../../../../config/addressing';
import { getStorage } from '../../../../features/storage';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { audit } from '../../../../features/auth/audit';
import { getCategoryByPublicId } from '../../../../features/categories/db';
import { getProductByPublicId, getProduct } from '../../../../features/products/db';
import { listVariants } from '../../../../features/products/variants';
import { eproloClientFor, loadEproloSettings } from '../../../../features/suppliers/eprolo/runtime';
import { NOT_CONNECTED_ERROR } from '../../../../features/suppliers/eprolo/push';
import { importEproloProduct } from '../../../../features/suppliers/eprolo/importer';
import { planLinks } from '../../../../features/suppliers/eprolo/linking';
import { replaceProductLinks } from '../../../../features/suppliers/eprolo/store';
import { isEproloNoData, type EproloProduct } from '../../../../features/suppliers/eprolo/client';
import { notInAccountMessage } from '../../../../features/suppliers/eprolo/browse';

export const prerender = false;

const PAGE = '/products/eprolo';
const EPROLO_ID = /^[A-Za-z0-9_-]{1,40}$/;

// POST /app/api/products/eprolo — import an EPROLO product, or link / unlink an existing product.
export const POST: APIRoute = async ({ request, redirect, locals }) => {
  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const back = (params: Record<string, string>) =>
    redirect(adminPath(`${PAGE}?${new URLSearchParams(params).toString()}`), 303);
  const fail = (msg: string, extra: Record<string, string> = {}) => back({ ...extra, error: msg });
  const db = tenantDb();

  if (action === 'unlink') {
    const product = await getProductByPublicId(db, String(form.get('product') ?? ''));
    if (!product) return fail('That product no longer exists.');
    await replaceProductLinks(db, product.id, []);
    await audit(locals.admin, 'product_updated', product.public_id, { eprolo: 'unlinked' }, request);
    return back({ notice: `${product.name} is no longer linked to EPROLO.` });
  }

  const eproloId = String(form.get('eprolo_id') ?? '').trim();
  if (!EPROLO_ID.test(eproloId)) return fail('Enter a valid EPROLO product ID.');
  const client = await eproloClientFor(db, await loadEproloSettings(db));
  if (!client) return fail(NOT_CONNECTED_ERROR);

  // A catalogue product has to be copied into the EPROLO account first: getproduct.html only knows account products,
  // and the copy has its own product and variant ids, which are the ones to preview, import and order with.
  if (action === 'add') {
    let added: EproloProduct[];
    try {
      added = await client.addProducts([eproloId]);
    } catch (err) {
      return fail((err as Error).message);
    }
    const copy = added[0];
    if (!copy) return fail(`EPROLO did not add product ${eproloId} to your account.`);
    const renumbered = copy.id !== eproloId ? ` as #${copy.id}` : '';
    return back({ id: copy.id, notice: `Added EPROLO catalogue product ${eproloId} to your EPROLO account${renumbered}.` });
  }

  let detail: EproloProduct | null;
  try {
    detail = await client.getProductDetail(eproloId);
  } catch (err) {
    if (isEproloNoData(err)) return fail(notInAccountMessage(eproloId), { id: eproloId });
    return fail((err as Error).message, { id: eproloId });
  }
  if (!detail) return fail(`EPROLO has no product ${eproloId}.`);

  if (action === 'import') {
    const currency = getConfig().currency;
    const markup = Number(String(form.get('markup') ?? '').trim() || '0');
    if (!Number.isFinite(markup) || markup < 0 || markup > 10000) return fail('Markup must be a percentage from 0 to 10000.', { id: eproloId });
    const priceRaw = String(form.get('price') ?? '').trim();
    const fixed = priceRaw ? toMinorUnits(Number(priceRaw), currency) : null;
    if (priceRaw && (!Number.isFinite(fixed) || (fixed ?? 0) <= 0)) return fail('Enter a price above zero, or leave it blank to use the markup.', { id: eproloId });
    let categoryId: number | null = null;
    const categoryPublicId = String(form.get('category') ?? '').trim();
    if (categoryPublicId) {
      const category = await getCategoryByPublicId(db, categoryPublicId);
      if (!category) return fail('That category no longer exists.', { id: eproloId });
      categoryId = category.id;
    }
    const result = await importEproloProduct({
      db,
      storage: getStorage(),
      fetch: (url, init) => fetch(url, init),
      product: detail,
      markupPercent: markup,
      fixedPriceCents: fixed,
      categoryId,
      active: String(form.get('active')) === '1',
      currency,
    });
    if (result.kind === 'exists') {
      const existing = await getProduct(db, result.productId);
      return fail(`EPROLO product ${eproloId} is already imported${existing ? ` as "${existing.name}"` : ''}.`);
    }
    await purgeCacheTags([CACHE_TAG.catalog]);
    const created = await getProduct(db, result.productId);
    await audit(locals.admin, 'product_created', created?.public_id ?? null, { eprolo: eproloId }, request);
    const issues = result.imageIssues.length ? ` ${result.imageIssues.length} image(s) could not be copied.` : '';
    return back({
      notice: `Imported "${created?.name ?? eproloId}" with ${result.variants || 'no'} variants and ${result.images} images.${issues}`,
      ...(created?.public_id ? { imported: created.public_id } : {}),
    });
  }

  if (action === 'link') {
    const product = await getProductByPublicId(db, String(form.get('product') ?? ''));
    if (!product) return fail('That product no longer exists.');
    const variants = await listVariants(db, product.id, true);
    const explicit = new Map<number, string>();
    for (const v of variants) explicit.set(v.id, String(form.get(`map:${v.public_id}`) ?? ''));
    explicit.set(0, String(form.get('map:product') ?? ''));
    const plan = planLinks({
      productId: product.id,
      localVariants: variants.map((v) => ({ id: v.id, label: v.label, sku: v.sku })),
      product: detail,
      explicit,
    });
    if (!plan.ok) return fail(plan.error, { link: product.public_id ?? '', id: eproloId });
    await replaceProductLinks(db, product.id, plan.links);
    await audit(locals.admin, 'product_updated', product.public_id, { eprolo: eproloId }, request);
    const rest = plan.unmatched.length ? ` Not linked: ${plan.unmatched.join(', ')}.` : '';
    return back({ notice: `${product.name} is linked to EPROLO product ${eproloId}.${rest}` });
  }

  return fail('Unknown action.');
};
