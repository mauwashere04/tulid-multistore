import plansJson from './plans.json';

/**
 * The plan catalogue. Every plan limit in the code base comes from here (the numbers live in plans.json); nothing
 * else hard-codes a limit. A store's plan is the `plan` column of its `tenants` row.
 */
export const PLAN_IDS = ['free', 'starter', 'growth'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export const LIMIT_KEYS = ['products', 'media_mb', 'seats', 'daily_requests', 'leads_bookings', 'emails'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type PlanLimits = Readonly<Record<LimitKey, number>>;

export interface Plan {
  id: PlanId;
  name: string;
  limits: PlanLimits;
}

/** Pure: validate a plans document. Throws, naming the plan and the key, on anything missing or not a whole number >= 0. */
export function parsePlans(input: unknown): Readonly<Record<PlanId, Plan>> {
  const plans = (input as { plans?: Record<string, { name?: unknown; limits?: Record<string, unknown> }> } | null)?.plans;
  if (!plans || typeof plans !== 'object') throw new Error('plans.json must be { "plans": { ... } }');
  const out = {} as Record<PlanId, Plan>;
  for (const id of PLAN_IDS) {
    const raw = plans[id];
    if (!raw) throw new Error(`plans.json: plan "${id}" is missing`);
    if (typeof raw.name !== 'string' || !raw.name) throw new Error(`plans.json: plan "${id}" needs a name`);
    const limits = {} as Record<LimitKey, number>;
    for (const key of LIMIT_KEYS) {
      const value = raw.limits?.[key];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new Error(`plans.json: plan "${id}" limit "${key}" must be a whole number of 0 or more`);
      }
      limits[key] = value;
    }
    out[id] = Object.freeze({ id, name: raw.name, limits: Object.freeze(limits) });
  }
  for (const id of Object.keys(plans)) {
    if (!(PLAN_IDS as readonly string[]).includes(id)) throw new Error(`plans.json: unknown plan "${id}"`);
  }
  return Object.freeze(out);
}

const PLANS = parsePlans(plansJson);

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

/** The plan with this id. Throws for an id that is not in the catalogue, so a typo in `tenants.plan` is not a silent free pass. */
export function getPlan(id: string): Plan {
  if (!isPlanId(id)) throw new Error(`Unknown plan "${String(id).slice(0, 30)}".`);
  return PLANS[id];
}

export function listPlans(): Plan[] {
  return PLAN_IDS.map((id) => PLANS[id]);
}

export function planLimits(id: string): PlanLimits {
  return getPlan(id).limits;
}
