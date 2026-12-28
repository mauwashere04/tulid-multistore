import { allowedCountries, hasCatchAllZone, type ShippingConfig } from './calculator';
import { countryName } from './countries';

/**
 * The "Ships to" line under the checkout country field, derived from every configured zone. A Rest of world ('*')
 * zone means any destination can be quoted, so listing only the explicit countries (e.g. "United States") would tell
 * a UK or Australian shopper they cannot order. Explicit countries keep the merchant's zone order. `null` = say
 * nothing (shipping is off, or no zone names a destination yet).
 */
export function shipsToText(cfg: ShippingConfig, name: (code: string) => string = countryName): string | null {
  if (!cfg.enabled) return null;
  if (hasCatchAllZone(cfg)) return 'Ships worldwide';
  const codes = allowedCountries(cfg);
  if (codes.length === 0) return null;
  return `Ships to: ${codes.map(name).join(', ')}`;
}
