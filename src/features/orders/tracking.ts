/** Supported carriers for fulfillment tracking. */
export const CARRIERS = [
  { code: 'usps', name: 'USPS' },
  { code: 'ups', name: 'UPS' },
  { code: 'fedex', name: 'FedEx' },
  { code: 'dhl', name: 'DHL' },
  { code: 'other', name: 'Other' },
] as const;

/** A carrier code for a free-text carrier name from a supplier ("DHL eCommerce", "4PX Standard") — 'other' if unknown. */
export function carrierCodeFromName(name: string | null | undefined): string {
  const n = (name ?? '').toLowerCase();
  if (/\busps\b/.test(n)) return 'usps';
  if (/\bfedex\b/.test(n)) return 'fedex';
  if (/\bdhl\b/.test(n)) return 'dhl';
  if (/\bups\b/.test(n)) return 'ups';
  return 'other';
}

export function carrierName(code: string | null): string {
  return CARRIERS.find((c) => c.code === code)?.name ?? code ?? '—';
}

/** Public tracking URL for a carrier + number, or null when not linkable. */
export function trackingUrl(carrier: string | null, number: string | null): string | null {
  if (!carrier || !number) return null;
  const n = encodeURIComponent(number);
  switch (carrier) {
    case 'usps':
      return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${n}`;
    case 'ups':
      return `https://www.ups.com/track?tracknum=${n}`;
    case 'fedex':
      return `https://www.fedex.com/fedextrack/?trknbr=${n}`;
    case 'dhl':
      return `https://www.dhl.com/en/express/tracking.html?AWB=${n}`;
    default:
      return null; // 'other' / unknown — show the number without a link
  }
}
