import { setSetting, type SettingKey } from '../settings/db';
import type { TenantDb } from '../tenant/tenantDb';
import { stepById } from './content';
import type { GuideState } from './progress';

const HIDDEN_KEY = 'onboarding_hidden' as const satisfies SettingKey;
const DONE_KEY = 'onboarding_done' as const satisfies SettingKey;
const SKIPPED_KEY = 'onboarding_skipped' as const satisfies SettingKey;

const EMPTY: GuideState = { hidden: false, manualDone: [], skipped: [] };

function idList(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === 'string');
  } catch {
    return [];
  }
}

/** Rows from one settings read. Malformed JSON is an empty list. Unknown keys are ignored. */
export function parseGuideState(rows: Array<{ key: string; value: string }> | null | undefined): GuideState {
  const map = new Map((rows ?? []).map((row) => [row.key, row.value]));
  return {
    hidden: map.get(HIDDEN_KEY) === '1',
    manualDone: idList(map.get(DONE_KEY)),
    skipped: idList(map.get(SKIPPED_KEY)),
  };
}

/** One query for the three guide keys. */
export async function getGuideState(db: TenantDb): Promise<GuideState> {
  const { results } = await db
    .prepare(
      `SELECT key, value FROM settings WHERE tenant_id = :tenant AND key IN ('${HIDDEN_KEY}', '${DONE_KEY}', '${SKIPPED_KEY}')`,
    )
    .all<{ key: string; value: string }>();
  return parseGuideState(results ?? []);
}

export async function setGuideHidden(db: TenantDb, hidden: boolean): Promise<void> {
  await setSetting(db, HIDDEN_KEY, hidden ? '1' : null);
}

export async function setGuideManualDone(db: TenantDb, ids: string[]): Promise<void> {
  const known = [...new Set(ids.filter((id) => stepById(id)?.manual))];
  await setSetting(db, DONE_KEY, known.length ? JSON.stringify(known) : null);
}

export async function setGuideSkipped(db: TenantDb, ids: string[]): Promise<void> {
  const known = [...new Set(ids.filter((id) => stepById(id)?.canSkip))];
  await setSetting(db, SKIPPED_KEY, known.length ? JSON.stringify(known) : null);
}

/**
 * Apply one posted guide action. Returns false when the action or step is not allowed.
 * hide and show do not need a step.
 */
export async function applyGuideAction(db: TenantDb, action: string, stepId: string): Promise<boolean> {
  if (action === 'hide') {
    await setGuideHidden(db, true);
    return true;
  }
  if (action === 'show') {
    await setGuideHidden(db, false);
    return true;
  }
  const step = stepById(stepId);
  if (!step) return false;
  const state = await getGuideState(db);
  if (action === 'done') {
    if (!step.manual) return false;
    await setGuideManualDone(db, [...state.manualDone, step.id]);
    await setGuideSkipped(db, state.skipped.filter((id) => id !== step.id));
    return true;
  }
  if (action === 'undo') {
    if (!step.manual && !step.canSkip) return false;
    await setGuideManualDone(db, state.manualDone.filter((id) => id !== step.id));
    await setGuideSkipped(db, state.skipped.filter((id) => id !== step.id));
    return true;
  }
  if (action === 'skip' || action === 'unskip') {
    if (!step.canSkip) return false;
    const next = action === 'skip'
      ? [...state.skipped, step.id]
      : state.skipped.filter((id) => id !== step.id);
    await setGuideSkipped(db, next);
    return true;
  }
  return false;
}
