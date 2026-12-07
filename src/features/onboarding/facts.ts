import { OWNER_UNAVAILABLE } from '../domains/capability';
import { paymentsInDemoMode } from '../payments';
import type { StoreSettings } from '../settings/db';
import { shippingFor } from '../shipping/effective';
import type { TenantDb } from '../tenant/tenantDb';
import type { SetupFacts } from './progress';

/** Terms matched on a published page slug or title. Shared by the SQL and the unit test. */
export const POLICY_TERMS = ['privacy', 'refund', 'return', 'shipping', 'terms', 'polic'] as const;

export function matchesPolicyTerm(text: string): boolean {
  const hay = text.toLowerCase();
  return POLICY_TERMS.some((term) => hay.includes(term));
}

function policyClause(): { sql: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const term of POLICY_TERMS) {
    const like = `%${term}%`;
    parts.push('lower(slug) LIKE ?', 'lower(title) LIKE ?');
    params.push(like, like);
  }
  return { sql: parts.join(' OR '), params };
}

/**
 * One statement for the three counts. Settings and hostname count are already loaded.
 */
export async function loadSetupFacts(
  db: TenantDb,
  settings: StoreSettings,
  hostnameCount: number,
  domain: { selfServe: boolean; reason: string } = { selfServe: false, reason: OWNER_UNAVAILABLE },
): Promise<SetupFacts> {
  const policy = policyClause();
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM products p WHERE p.tenant_id = :tenant AND p.active = 1) AS active_products,
         (SELECT COUNT(*) FROM theme_installs WHERE tenant_id = :tenant AND role = 'live') AS live_themes,
         (SELECT COUNT(*) FROM pages WHERE tenant_id = :tenant AND published = 1 AND (${policy.sql})) AS policy_pages`,
    )
    .bind(...policy.params)
    .first<{ active_products: number; live_themes: number; policy_pages: number }>();
  const shipping = shippingFor(settings);
  const emailReady =
    settings.emailEnabled &&
    settings.emailFrom != null &&
    (settings.emailProvider === 'cloudflare' || settings.configuredSecrets.includes('resend_api_key'));
  return {
    setupComplete: settings.setupComplete,
    logo: settings.logoImageKey != null,
    activeProducts: Number(row?.active_products ?? 0),
    liveTheme: Number(row?.live_themes ?? 0) > 0,
    publishedPolicyPages: Number(row?.policy_pages ?? 0),
    shippingValid: settings.shippingConfig.status === 'valid' && !shipping.issue,
    paymentsReal: !paymentsInDemoMode(settings),
    emailReady,
    hostnameCount,
    domainSelfServe: domain.selfServe,
    domainReason: domain.reason,
  };
}
