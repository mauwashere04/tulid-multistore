import { env } from 'cloudflare:workers';

/**
 * Which build of Storepier this Worker is.
 *
 *   selfhost  someone running their own copy (the default: nothing is turned on that a self-hoster has not asked for)
 *   hosted    the operated service
 *
 * Read from the STOREPIER_EDITION variable. An unset or empty value means selfhost; any other value than the two
 * above is a configuration mistake and throws, rather than quietly running as the wrong edition.
 *
 * (src/config.ts is the older, separate store-settings module. This folder, src/config/, holds the edition, the
 * feature flags and the plan catalogue; import these files by their full path, e.g. '../config/plans'.)
 */
export type Edition = 'hosted' | 'selfhost';

export const DEFAULT_EDITION: Edition = 'selfhost';

/** Pure: turn the raw variable into an edition. */
export function parseEdition(raw: string | null | undefined): Edition {
  const value = raw?.trim().toLowerCase();
  if (!value) return DEFAULT_EDITION;
  if (value === 'hosted' || value === 'selfhost') return value;
  throw new Error(`STOREPIER_EDITION must be "hosted" or "selfhost" (got "${value.slice(0, 20)}").`);
}

/** This Worker's edition. */
export function getEdition(): Edition {
  return parseEdition((env as unknown as { STOREPIER_EDITION?: string }).STOREPIER_EDITION);
}
