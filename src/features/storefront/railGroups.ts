/** Checkout rail groups. New rails are added here and every surface reads this list. */

export interface RailGroup {
  id: string;
  label: string;
  rails: string[];
}

export const RAIL_GROUPS: RailGroup[] = [
  { id: 'ewallet', label: 'E-wallets', rails: ['paymongo_gcash', 'paymongo_maya'] },
  { id: 'card', label: 'Card', rails: ['stripe', 'paymongo_card'] },
  { id: 'online', label: 'Other online payments', rails: ['paypal', 'xendit'] },
  { id: 'transfer', label: 'Send a transfer', rails: ['gcash', 'bank'] },
  { id: 'cod', label: 'Pay on delivery', rails: ['cod'] },
  { id: 'transfer', label: 'Bank transfer', rails: ['transfer'] },
  { id: 'crypto', label: 'Crypto', rails: ['lightning', 'opennode'] },
  { id: 'dev', label: 'Development', rails: ['demo'] },
];

export const RAIL_COPY: Record<string, { name: string; sub: string }> = {
  stripe: { name: 'Credit or debit card', sub: 'Visa, Mastercard' },
  paymongo_gcash: { name: 'GCash', sub: 'Approve on a secure PayMongo page' },
  paymongo_maya: { name: 'Maya', sub: 'Approve on a secure PayMongo page' },
  paymongo_card: { name: 'Credit or debit card', sub: 'Visa, Mastercard via PayMongo' },
  paymongo: { name: 'GCash or Maya', sub: 'Approve on a secure PayMongo page' },
  paypal: { name: 'PayPal', sub: 'Pay with your PayPal account' },
  xendit: { name: 'Xendit', sub: 'E-wallets, cards and online banking on a Xendit page' },
  gcash: { name: 'GCash transfer', sub: 'Send to our GCash number, then upload your receipt' },
  bank: { name: 'Bank transfer', sub: 'Transfer to our bank account, then upload your receipt' },
  cod: { name: 'Cash on delivery', sub: 'Pay the rider in cash' },
  transfer: { name: 'Bank transfer or e-wallet', sub: 'BDO, BPI, GCash or Maya. Upload your proof after you send it.' },
  lightning: { name: 'Bitcoin Lightning', sub: 'Scan a Lightning invoice' },
  opennode: { name: 'Bitcoin', sub: 'On-chain or Lightning via OpenNode' },
  demo: { name: 'Demo order', sub: 'No payment is taken' },
};

const PAYMONGO_OPTIONS = ['paymongo_gcash', 'paymongo_maya', 'paymongo_card'] as const;
export type PaymongoOption = (typeof PAYMONGO_OPTIONS)[number];

export function isPaymongoOption(value: string): value is PaymongoOption {
  return (PAYMONGO_OPTIONS as readonly string[]).includes(value);
}

/** The rail the checkout API already settles. PayMongo options share that rail. */
export function checkoutMethod(rail: string): string {
  return isPaymongoOption(rail) ? 'paymongo' : rail;
}

/** Expand an enabled `paymongo` rail into the three test-mode options. */
export function displayRails(enabled: readonly string[]): string[] {
  const out: string[] = [];
  for (const rail of enabled) {
    if (rail === 'paymongo') out.push(...PAYMONGO_OPTIONS);
    else out.push(rail);
  }
  return out;
}

/**
 * An explicit posted method is either that rail or an error.
 * It never falls through to another rail (a posted `cod` must not become PayPal).
 * An empty post still means "use the first available rail" for express checkout.
 */
export function resolvePostedMethod(
  posted: string,
  available: readonly string[],
): { method: string } | { error: string } {
  const raw = posted.trim();
  if (!raw) {
    const fallback = available[0];
    if (!fallback) return { error: 'That payment method is not available.' };
    return { method: fallback };
  }
  const normalized = checkoutMethod(raw);
  if (normalized === 'cod' && !available.includes('cod')) {
    return { error: 'Cash on delivery is not available.' };
  }
  if (!available.includes(normalized)) {
    return { error: 'That payment method is not available.' };
  }
  return { method: normalized };
}

export function groupsFor(enabled: readonly string[]): { group: RailGroup; rails: string[] }[] {
  const set = new Set(displayRails(enabled));
  return RAIL_GROUPS.map((group) => ({
    group,
    rails: group.rails.filter((rail) => set.has(rail)),
  })).filter((entry) => entry.rails.length > 0);
}
