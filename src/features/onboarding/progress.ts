import { can, type Role } from '../auth/roles';
import { SETUP_STEPS, type SetupStep } from './content';

export interface SetupFacts {
  setupComplete: boolean;
  logo: boolean;
  activeProducts: number;
  liveTheme: boolean;
  publishedPolicyPages: number;
  shippingValid: boolean;
  paymentsReal: boolean;
  emailReady: boolean;
  hostnameCount: number;
  domainSelfServe: boolean;
  domainReason: string;
}

export interface GuideState {
  hidden: boolean;
  manualDone: string[];
  skipped: string[];
}

export type StepStatus = 'done' | 'skipped' | 'todo';

export interface StepProgress {
  id: string;
  status: StepStatus;
}

export interface Progress {
  steps: StepProgress[];
  done: number;
  /** Steps that are not skipped. */
  total: number;
  /** 0-100, rounded. 100 when total is 0. */
  percent: number;
  complete: boolean;
  firstOpenId: string | null;
}

const EMPTY_STATE: GuideState = { hidden: false, manualDone: [], skipped: [] };

function detected(step: SetupStep, facts: SetupFacts): boolean {
  switch (step.id) {
    case 'basics':
      return facts.setupComplete;
    case 'logo':
      return facts.logo;
    case 'product':
      return facts.activeProducts > 0;
    case 'theme':
      return facts.liveTheme;
    case 'policies':
      return facts.publishedPolicyPages > 0;
    case 'shipping':
      return facts.shippingValid;
    case 'payments':
      return facts.paymentsReal;
    case 'email':
      return facts.emailReady;
    case 'domain':
      return facts.hostnameCount > 0;
    default:
      return false;
  }
}

function hasId(ids: string[], id: string): boolean {
  return ids.includes(id);
}

/**
 * Pure progress from store facts and saved guide state.
 * Pass `steps` only in tests (the empty list is the 0-step case).
 */
export function computeProgress(
  facts: SetupFacts,
  state: GuideState = EMPTY_STATE,
  steps: readonly SetupStep[] = SETUP_STEPS,
): Progress {
  const manualDone = state.manualDone ?? [];
  const skipped = state.skipped ?? [];
  const listed: StepProgress[] = steps.map((step) => {
    const auto = !step.manual && detected(step, facts);
    const byHand = step.manual && hasId(manualDone, step.id);
    if (auto || byHand) return { id: step.id, status: 'done' };
    if (step.canSkip && hasId(skipped, step.id)) return { id: step.id, status: 'skipped' };
    return { id: step.id, status: 'todo' };
  });
  const counted = listed.filter((step) => step.status !== 'skipped');
  const total = counted.length;
  const done = counted.filter((step) => step.status === 'done').length;
  const percent = total === 0 ? 100 : Math.round((done / total) * 100);
  return {
    steps: listed,
    done,
    total,
    percent,
    complete: done === total,
    firstOpenId: listed.find((step) => step.status === 'todo')?.id ?? null,
  };
}

/** The home card. Owners and platform operators only, and only while work remains. */
export function showsGuide(
  role: Role | null | undefined,
  state: GuideState,
  progress: Progress,
): boolean {
  return can(role, 'owner-admin') && !state.hidden && !progress.complete;
}
