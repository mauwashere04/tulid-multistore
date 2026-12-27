import { variantCostCents, variantLabel, type EproloProduct, type EproloVariant } from './client';
import type { SupplierLinkInput } from './store';

/**
 * Link an existing store product to an EPROLO product. Pure: decides which EPROLO variant each store variant orders,
 * so the rules are unit-tested. An explicit choice from the link editor wins; otherwise SKU, then label, then "EPROLO
 * has only one variant". A store variant with no match stays unlinked (and is reported) rather than being guessed:
 * pushing the wrong variant ships the wrong item.
 */
export interface LocalVariant {
  id: number;
  label: string;
  sku: string | null;
}

export type LinkPlan = { ok: true; links: SupplierLinkInput[]; unmatched: string[] } | { ok: false; error: string };

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

function link(productId: number, variantId: number, product: EproloProduct, v: EproloVariant): SupplierLinkInput {
  return {
    productId,
    variantId,
    externalProductId: product.id,
    externalVariantId: v.id,
    externalSku: v.sku ?? null,
    costCents: variantCostCents(v),
  };
}

export function planLinks(input: {
  productId: number;
  localVariants: LocalVariant[];
  product: EproloProduct;
  /** Store variant id (0 = the product itself) -> EPROLO variant id, from the link editor. Blank = automatic. */
  explicit?: Map<number, string>;
}): LinkPlan {
  const { productId, product } = input;
  const remote = product.variantlist;
  const explicit = input.explicit ?? new Map<number, string>();
  if (remote.length === 0) return { ok: false, error: 'That EPROLO product has no variants to order.' };
  const byId = new Map(remote.map((v) => [v.id, v]));

  const pick = (localId: number): EproloVariant | null | 'invalid' => {
    const chosen = explicit.get(localId)?.trim();
    if (!chosen) return null;
    return byId.get(chosen) ?? 'invalid';
  };

  if (input.localVariants.length === 0) {
    const chosen = pick(0);
    if (chosen === 'invalid') return { ok: false, error: 'That EPROLO variant does not belong to the product.' };
    const v = chosen ?? (remote.length === 1 ? remote[0] : null);
    if (!v) return { ok: false, error: 'This EPROLO product has several variants: choose the one this product orders.' };
    return { ok: true, links: [link(productId, 0, product, v)], unmatched: [] };
  }

  const links: SupplierLinkInput[] = [];
  const unmatched: string[] = [];
  for (const local of input.localVariants) {
    const chosen = pick(local.id);
    if (chosen === 'invalid') return { ok: false, error: `The EPROLO variant chosen for "${local.label}" does not belong to the product.` };
    const v =
      chosen ??
      (local.sku ? remote.find((r) => r.sku && norm(r.sku) === norm(local.sku)) : undefined) ??
      remote.find((r) => norm(variantLabel(r)) === norm(local.label)) ??
      (remote.length === 1 ? remote[0] : undefined);
    if (v) links.push(link(productId, local.id, product, v));
    else unmatched.push(local.label);
  }
  if (links.length === 0) {
    return { ok: false, error: 'None of this product’s variants matched an EPROLO variant: choose them in the link editor.' };
  }
  return { ok: true, links, unmatched };
}
