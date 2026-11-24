import { planLimits, type PlanId } from '../../config/plans';

/**
 * Fair-share daily budget. No I/O. The pool is the account cap minus the platform
 * reserve. Each active store keeps a floor, then the leftover room is shared by
 * weight and recent demand. The §3.5 red rule (released reserve only goes to
 * stores under their floor) and the crawler share are R5 work.
 */
export interface BudgetConfig {
  dailyCap: number;
  platformReserve: number;
  spikeReservePct: number;
  weights: Readonly<Record<PlanId, number>>;
  maxShare: number;
  maxShrink: number;
  minFreeFloor: number;
  admissionMargin: number;
  pool: Readonly<{ amber: number; red: number; black: number; accountBlack: number }>;
  warnAt: number;
  warnLeave: number;
  overLeave: number;
  leaveRuns: number;
  overMinStayMs: number;
}

export const BUDGET_DEFAULTS: BudgetConfig = Object.freeze({
  dailyCap: 100_000,
  platformReserve: 20_000,
  spikeReservePct: 0.15,
  weights: Object.freeze({ free: 1, starter: 4, growth: 10 }),
  maxShare: 0.7,
  maxShrink: 0.1,
  minFreeFloor: 200,
  admissionMargin: 0.2,
  pool: Object.freeze({ amber: 0.75, red: 0.88, black: 0.96, accountBlack: 95_000 }),
  warnAt: 0.8,
  warnLeave: 0.7,
  overLeave: 0.9,
  leaveRuns: 2,
  overMinStayMs: 600_000,
});

export type PoolLevel = 'green' | 'amber' | 'red' | 'black';
export type StoreLevel = 'ok' | 'info' | 'warn' | 'over';

export interface LevelState {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  level: StoreLevel;
  enteredAt: number;
  belowRuns: number;
  notified: { warn: boolean; over: boolean };
}

export interface StoreUsage {
  tenantId: string;
  plan: PlanId;
  active: boolean;
  usedToday: number;
  lastHour: number;
  sameHourYesterday: number;
}

export interface StoreBudget {
  floor: number;
  share: number;
  effective: number;
  level: LevelState;
  notify: 'warn' | 'over' | null;
  state: 'ok' | 'warn' | 'over';
}

export interface BudgetRun {
  pool: PoolLevel;
  room: number;
  held: number;
  leftover: number;
  unallocated: number;
  /** Admission capacity C. Floors are scaled so their sum never exceeds this. */
  capacity: number;
  /** Pre-scaling sum: paid plan floors plus Free stores at the unscaled Free floor. */
  committed: number;
  /** True when committed exceeds capacity. Floors were scaled; the pool was not over-promised. */
  overcommitted: boolean;
  perStore: Map<string, StoreBudget>;
}

export interface FloorAdmission {
  floors: Map<string, number>;
  perPlan: Record<PlanId, number>;
  capacity: number;
  committed: number;
  overcommitted: boolean;
}

const poolPoints = (cfg: BudgetConfig) => cfg.dailyCap - cfg.platformReserve;
const spikePoints = (cfg: BudgetConfig) => Math.round(poolPoints(cfg) * cfg.spikeReservePct);

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/** How much of the spike reserve is still locked. Hours are UTC. */
export function lockedReserve(now: Date, spike: number): number {
  const hour = now.getUTCHours();
  if (hour <= 14) return spike;
  if (hour <= 17) return spike / 2;
  if (hour <= 20) return spike / 4;
  return 0;
}

/**
 * Floors for this run. Active stores are admitted in plan priority. Free shrinks first, down to
 * minFreeFloor. When paid floors plus Free floors at that minimum still exceed capacity, every
 * plan is scaled by the same ratio so the sum of active floors never exceeds capacity. perPlan
 * is that result, and inactive stores use it too. committed is the pre-scaling sum.
 */
export function admitFloors(
  stores: readonly { tenantId: string; plan: PlanId; active: boolean }[],
  cfg: BudgetConfig = BUDGET_DEFAULTS,
): FloorAdmission {
  const active = stores.filter((store) => store.active);
  const planFloor = (plan: PlanId) => planLimits(plan).daily_requests;
  const capacity = Math.round((poolPoints(cfg) - spikePoints(cfg)) * (1 - cfg.admissionMargin));
  const paid = active.filter((store) => store.plan !== 'free').reduce((sum, store) => sum + planFloor(store.plan), 0);
  const free = active.filter((store) => store.plan === 'free');
  const natural = active.reduce((sum, store) => sum + planFloor(store.plan), 0);
  const freeBase =
    natural <= capacity || free.length === 0
      ? planFloor('free')
      : Math.min(planFloor('free'), Math.max(cfg.minFreeFloor, Math.floor((capacity - paid) / free.length)));
  const committed = paid + free.length * freeBase;
  const overcommitted = committed > capacity;
  const scale = (base: number) => (overcommitted ? Math.floor((base * capacity) / committed) : base);
  const perPlan: Record<PlanId, number> = {
    free: scale(freeBase),
    starter: scale(planFloor('starter')),
    growth: scale(planFloor('growth')),
  };
  const floors = new Map<string, number>();
  for (const store of active) floors.set(store.tenantId, perPlan[store.plan]);
  return { floors, perPlan, capacity, committed, overcommitted };
}

/** Floors for active stores only. Inactive stores are omitted. */
export function admittedFloors(
  stores: readonly { tenantId: string; plan: PlanId; active: boolean }[],
  cfg: BudgetConfig = BUDGET_DEFAULTS,
): Map<string, number> {
  return admitFloors(stores, cfg).floors;
}

/** Account pressure. Thresholds are shares of the pool P. The account total can force black on its own. */
export function poolLevel(storeUsedToday: number, accountUsedToday: number, cfg: BudgetConfig = BUDGET_DEFAULTS): PoolLevel {
  const pool = poolPoints(cfg);
  if (storeUsedToday >= cfg.pool.black * pool || accountUsedToday >= cfg.pool.accountBlack) return 'black';
  if (storeUsedToday >= cfg.pool.red * pool) return 'red';
  if (storeUsedToday >= cfg.pool.amber * pool) return 'amber';
  return 'green';
}

/** The value stored on tenants.budget_state. Info stays ok. */
export function budgetState(level: StoreLevel): 'ok' | 'warn' | 'over' {
  if (level === 'over') return 'over';
  if (level === 'warn') return 'warn';
  return 'ok';
}

function freshLevel(now: Date): LevelState {
  return { day: utcDay(now), level: 'ok', enteredAt: now.getTime(), belowRuns: 0, notified: { warn: false, over: false } };
}

/**
 * Move one store's level. A missing state, or a state from another UTC day,
 * starts at ok and is then judged for this run. Warn and over notify once each
 * per day, and only when the store enters that level. Crossing both in one run
 * notifies over and marks warn as already sent.
 */
export function nextLevel(
  prev: LevelState | undefined,
  x: { used: number; effective: number; floor: number; now: Date },
  cfg: BudgetConfig = BUDGET_DEFAULTS,
): { state: LevelState; notify: 'warn' | 'over' | null } {
  const state = !prev || prev.day !== utcDay(x.now) ? freshLevel(x.now) : {
    day: prev.day,
    level: prev.level,
    enteredAt: prev.enteredAt,
    belowRuns: prev.belowRuns,
    notified: { warn: prev.notified.warn, over: prev.notified.over },
  };
  let notify: 'warn' | 'over' | null = null;
  const nowMs = x.now.getTime();
  const warnEnter = Math.max(cfg.warnAt * x.effective, x.floor);
  const warnExit = cfg.warnLeave * x.effective;
  const overExit = cfg.overLeave * x.effective;

  const enter = (level: 'warn' | 'over') => {
    state.level = level;
    state.enteredAt = nowMs;
    state.belowRuns = 0;
    if (level === 'over') {
      state.notified.warn = true;
      if (!state.notified.over) {
        state.notified.over = true;
        notify = 'over';
      }
      return;
    }
    if (!state.notified.warn) {
      state.notified.warn = true;
      notify = 'warn';
    }
  };

  if (x.used >= x.effective) {
    if (state.level !== 'over') enter('over');
    else state.belowRuns = 0;
  } else if (state.level === 'over') {
    if (!(x.used < overExit)) state.belowRuns = 0;
    else if (nowMs - state.enteredAt >= cfg.overMinStayMs) {
      state.belowRuns += 1;
      if (state.belowRuns >= cfg.leaveRuns) {
        state.level = x.used >= warnExit ? 'warn' : x.used > x.floor ? 'info' : 'ok';
        state.enteredAt = nowMs;
        state.belowRuns = 0;
      }
    }
  } else if (x.used >= warnEnter) {
    if (state.level !== 'warn') enter('warn');
    else state.belowRuns = 0;
  } else if (state.level === 'warn') {
    if (!(x.used < warnExit)) state.belowRuns = 0;
    else {
      state.belowRuns += 1;
      if (state.belowRuns >= cfg.leaveRuns) {
        state.level = x.used > x.floor ? 'info' : 'ok';
        state.enteredAt = nowMs;
        state.belowRuns = 0;
      }
    }
  } else if (state.level === 'ok' && x.used > x.floor) {
    state.level = 'info';
    state.enteredAt = nowMs;
    state.belowRuns = 0;
  }

  return { state, notify };
}

/**
 * One budget pass. Inactive stores hold nothing and take no share, and their
 * effective budget is still at least this run's floor for their plan. A previous
 * pass from the same UTC day stops growth while the pool is amber or red, and
 * limits a shrink to maxShrink except when the pool is black.
 */
export function computeBudgets(
  input: {
    now: Date;
    stores: StoreUsage[];
    previous: ReadonlyMap<string, { effective: number; level: LevelState }>;
    accountUsedToday: number;
  },
  cfg: BudgetConfig = BUDGET_DEFAULTS,
): BudgetRun {
  const { now, stores, previous, accountUsedToday } = input;
  const day = utcDay(now);
  const active = stores.filter((store) => store.active);
  const admission = admitFloors(stores, cfg);
  const floors = admission.floors;
  const used = stores.reduce((sum, store) => sum + store.usedToday, 0);
  const reserve = lockedReserve(now, spikePoints(cfg));
  const room = Math.max(0, poolPoints(cfg) - used - reserve);
  let held = 0;
  for (const store of active) held += Math.max(0, (floors.get(store.tenantId) ?? 0) - store.usedToday);
  const leftover = Math.max(0, room - held);
  const demand = new Map<string, number>();
  let weightDemand = 0;
  for (const store of active) {
    const want = Math.max(store.lastHour, store.sameHourYesterday);
    demand.set(store.tenantId, want);
    weightDemand += cfg.weights[store.plan] * want;
  }
  const shareCap = Math.round(cfg.maxShare * leftover);
  const shares = new Map<string, number>();
  for (const store of active) {
    const want = demand.get(store.tenantId) ?? 0;
    let share = weightDemand === 0 ? 0 : Math.round((leftover * cfg.weights[store.plan] * want) / weightDemand);
    if (active.length > 1) share = Math.min(share, shareCap);
    shares.set(store.tenantId, share);
  }
  let shared = 0;
  for (const share of shares.values()) shared += share;
  const unallocated = leftover - shared;
  const pool = poolLevel(used, accountUsedToday, cfg);
  const perStore = new Map<string, StoreBudget>();
  for (const store of stores) {
    const floor = store.active ? (floors.get(store.tenantId) ?? 0) : admission.perPlan[store.plan];
    const share = shares.get(store.tenantId) ?? 0;
    let effective = store.active ? store.usedToday + Math.max(0, floor - store.usedToday) + share : Math.max(store.usedToday, floor);
    const prev = previous.get(store.tenantId);
    if (prev && prev.level.day === day) {
      if (pool === 'black') effective = Math.max(store.usedToday, floor);
      else {
        if (pool === 'amber' || pool === 'red') effective = Math.min(effective, prev.effective);
        effective = Math.max(effective, Math.floor(prev.effective * (1 - cfg.maxShrink)));
      }
    }
    effective = Math.max(effective, floor);
    const level = nextLevel(prev && prev.level.day === day ? prev.level : undefined, { used: store.usedToday, effective, floor, now }, cfg);
    perStore.set(store.tenantId, { floor, share, effective, level: level.state, notify: level.notify, state: budgetState(level.state.level) });
  }
  return {
    pool,
    room,
    held,
    leftover,
    unallocated,
    capacity: admission.capacity,
    committed: admission.committed,
    overcommitted: admission.overcommitted,
    perStore,
  };
}
