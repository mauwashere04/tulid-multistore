/** Newest draft to open, or a signal to create one. Pure: no database write. */

export interface EnsureDraftInstall {
  id: string;
  role: string;
  updatedAt: string;
}

export type EnsureDraftResult = { kind: 'existing'; id: string } | { kind: 'create' };

/**
 * When any draft exists, return the newest by `updatedAt`. Otherwise the caller may create one.
 * A tie keeps the later row in the list.
 */
export function ensureDraft(installs: readonly EnsureDraftInstall[]): EnsureDraftResult {
  let newest: EnsureDraftInstall | null = null;
  for (const install of installs) {
    if (install.role !== 'draft') continue;
    if (!newest || install.updatedAt >= newest.updatedAt) newest = install;
  }
  return newest ? { kind: 'existing', id: newest.id } : { kind: 'create' };
}
