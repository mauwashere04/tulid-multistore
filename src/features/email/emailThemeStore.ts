import { getConfig } from '../../config';
import { getTheme } from '../../themes/resolve';
import { readEmailPlan } from '../platform/plans';
import { getStoreSettings } from '../settings/db';
import { currentTenant, platformDb, tenantDb, tryCurrentTenant } from '../tenant/context';
import type { TenantDb } from '../tenant/tenantDb';
import { storeBaseUrl } from '../tenant/storeUrl';
import { THEME_LIVE_SQL, toThemeInstall, type ThemeInstallRow } from '../theme/installs';
import type { StoreMail } from '../auth/codeMail';
import { DEFAULT_EMAIL_THEME, resolveEmailTheme, type EmailTheme } from './emailTheme';
import { loadEmailWording } from './wordingStore';

let themeFailedLogged = false;

/**
 * The live theme, reduced for email. Any failure (a missing install, a bad manifest, a D1 error) logs once
 * per isolate and returns the default theme with the Powered-by line on, which is the Free treatment.
 */
export async function loadEmailTheme(
  db: TenantDb,
  opts: { storeName: string; origin: string; logoImageKey: string | null },
): Promise<EmailTheme> {
  try {
    const row = await db.prepare(THEME_LIVE_SQL).first<ThemeInstallRow>();
    const install = toThemeInstall(row, db.tenantId);
    const manifest = getTheme(install?.themeId ?? tryCurrentTenant()?.themeId).manifest;
    const plan = await readEmailPlan(platformDb(), db.tenantId);
    return resolveEmailTheme({
      manifest,
      settings: install?.settings ?? {},
      storeName: opts.storeName,
      origin: opts.origin,
      imageBaseUrl: getConfig().images.baseUrl,
      logoImageKey: opts.logoImageKey,
      plan,
    });
  } catch {
    if (!themeFailedLogged) {
      themeFailedLogged = true;
      console.error(JSON.stringify({ event: 'email_theme_failed' }));
    }
    return { ...DEFAULT_EMAIL_THEME, poweredBy: true };
  }
}

/** Store name, editable wording and email theme for the tenant in scope. Never throws. */
export async function loadStoreMail(): Promise<StoreMail> {
  try {
    const db = tenantDb();
    const settings = await getStoreSettings(db);
    const storeName = settings.storeName || getConfig().storeName;
    const wording = await loadEmailWording(db);
    const origin = storeBaseUrl(currentTenant());
    const theme = await loadEmailTheme(db, { storeName, origin, logoImageKey: settings.logoImageKey });
    return { storeName, wording, theme };
  } catch {
    return { storeName: getConfig().storeName, wording: null, theme: undefined };
  }
}
