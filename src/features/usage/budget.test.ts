import { describe, expect, it, vi } from 'vitest';
import {
  admittedFloors,
  budgetState,
  computeBudgets,
  lockedReserve,
  nextLevel,
  poolLevel,
  type LevelState,
  type StoreUsage,
} from './budget';
import { foldUsage, hourlyUsageSql, parseUsageRows, queryUsage, type HourRow } from './aeSql';

const NOW = new Date('2026-11-24T06:00:00.000Z');
const at = (ms: number) => new Date(NOW.getTime() + ms);

const store = (over: Partial<StoreUsage> & Pick<StoreUsage, 'tenantId'>): StoreUsage => ({
  plan: 'free',
  active: true,
  usedToday: 0,
  lastHour: 0,
  sameHourYesterday: 0,
  ...over,
});

describe('worked examples', () => {
  it('shares example A across three Free stores with the reserve locked', () => {
    const run = computeBudgets({
      now: NOW,
      accountUsedToday: 20_450,
      previous: new Map(),
      stores: [
        store({ tenantId: 'A', usedToday: 20_000, lastHour: 5_000, sameHourYesterday: 50 }),
        store({ tenantId: 'B', usedToday: 300, lastHour: 30, sameHourYesterday: 40 }),
        store({ tenantId: 'C', usedToday: 150, lastHour: 10, sameHourYesterday: 120 }),
      ],
    });
    expect(run.room).toBe(47_550);
    expect(run.held).toBe(550);
    expect(run.leftover).toBe(47_000);
    expect(run.unallocated).toBe(12_643);
    expect(run.perStore.get('A')).toMatchObject({ share: 32_900, effective: 52_900 });
    expect(run.perStore.get('B')).toMatchObject({ share: 364, effective: 864 });
    expect(run.perStore.get('C')).toMatchObject({ share: 1_093, effective: 1_593 });
  });

  it('gives the only active store the whole leftover, with no share cap', () => {
    const run = computeBudgets({
      now: NOW,
      accountUsedToday: 20_000,
      previous: new Map(),
      stores: [store({ tenantId: 'A', usedToday: 20_000, lastHour: 5_000, sameHourYesterday: 50 })],
    });
    expect(run.perStore.get('A')?.share).toBe(48_000);
    expect(run.perStore.get('A')?.effective).toBe(68_000);
  });

  it('shares example B across one heavy store, five medium stores, and 24 light stores', () => {
    const stores = [
      store({ tenantId: 'big', usedToday: 25_000, lastHour: 4_000, sameHourYesterday: 0 }),
      ...Array.from({ length: 5 }, (_, i) => store({ tenantId: `m${i}`, usedToday: 1_200, lastHour: 150, sameHourYesterday: 0 })),
      ...Array.from({ length: 24 }, (_, i) => store({ tenantId: `s${i}`, usedToday: 200, lastHour: 25, sameHourYesterday: 0 })),
    ];
    const run = computeBudgets({
      now: new Date('2026-11-24T12:00:00.000Z'),
      accountUsedToday: 35_800,
      previous: new Map(),
      stores,
    });
    expect(run.unallocated).toBe(1_187);
    expect(run.perStore.get('big')?.effective).toBe(42_500);
    expect(run.perStore.get('m0')?.effective).toBe(1_901);
    expect(run.perStore.get('s0')?.effective).toBe(617);
  });
});

describe('lockedReserve', () => {
  const spike = 12_000;
  it.each([
    ['2026-11-24T14:59:00.000Z', 12_000],
    ['2026-11-24T15:00:00.000Z', 6_000],
    ['2026-11-24T18:00:00.000Z', 3_000],
    ['2026-11-24T21:00:00.000Z', 0],
    ['2026-11-24T23:59:00.000Z', 0],
  ])('%s locks %i', (iso, expected) => {
    expect(lockedReserve(new Date(iso), spike)).toBe(expected);
  });
});

describe('admittedFloors', () => {
  const frees = (count: number) => Array.from({ length: count }, (_, i) => store({ tenantId: `f${i}` }));

  it('keeps 500 for 108 Free stores and shrinks past the fit', () => {
    expect(admittedFloors(frees(108)).get('f0')).toBe(500);
    expect(admittedFloors(frees(150)).get('f0')).toBe(362);
    // R5a: 400 * 200 = 80000 > 54400, so the floor is 200 * 54400 / 80000 = 136.
    expect(admittedFloors(frees(400)).get('f0')).toBe(136);
  });

  it('keeps a Growth floor while Free floors shrink, and holds nothing for an inactive store', () => {
    const floors = admittedFloors([
      ...frees(100),
      store({ tenantId: 'g', plan: 'growth' }),
      store({ tenantId: 'off', active: false }),
    ]);
    expect(floors.get('g')).toBe(25_000);
    expect(floors.get('f0')).toBe(294);
    expect(floors.size).toBe(101);
    expect(floors.has('off')).toBe(false);
  });
});

describe('poolLevel', () => {
  const pool = 80_000;
  it('steps through the shares of the pool and the account black line', () => {
    expect(poolLevel(pool * 0.75 - 1, 0)).toBe('green');
    expect(poolLevel(pool * 0.75, 0)).toBe('amber');
    expect(poolLevel(pool * 0.88, 0)).toBe('red');
    expect(poolLevel(pool * 0.96, 0)).toBe('black');
    expect(poolLevel(0, 95_000)).toBe('black');
  });
});

describe('previous-run rules', () => {
  const quiet = store({ tenantId: 'A', usedToday: 50_000, lastHour: 1, sameHourYesterday: 0 });
  const level = (day: string): LevelState => ({ day, level: 'ok', enteredAt: 0, belowRuns: 0, notified: { warn: false, over: false } });

  it('limits a shrink to 10 percent while the pool is green', () => {
    const run = computeBudgets({
      now: NOW,
      accountUsedToday: 50_000,
      stores: [quiet],
      previous: new Map([['A', { effective: 80_000, level: level('2026-11-24') }]]),
    });
    expect(run.pool).toBe('green');
    expect(run.perStore.get('A')?.effective).toBe(72_000);
  });

  it('stops budgets growing while the pool is amber', () => {
    const run = computeBudgets({
      now: new Date('2026-11-24T21:00:00.000Z'),
      accountUsedToday: 60_000,
      stores: [store({ tenantId: 'A', usedToday: 60_000, lastHour: 1, sameHourYesterday: 0 })],
      previous: new Map([['A', { effective: 50_000, level: level('2026-11-24') }]]),
    });
    expect(run.pool).toBe('amber');
    expect(run.perStore.get('A')?.effective).toBe(50_000);
  });

  it('drops to the used amount or the floor when the pool is black', () => {
    const run = computeBudgets({
      now: new Date('2026-11-24T21:00:00.000Z'),
      accountUsedToday: 95_000,
      stores: [store({ tenantId: 'A', usedToday: 100, lastHour: 1, sameHourYesterday: 0 })],
      previous: new Map([['A', { effective: 80_000, level: level('2026-11-24') }]]),
    });
    expect(run.pool).toBe('black');
    expect(run.perStore.get('A')?.effective).toBe(500);
  });

  it('gives an inactive store no share and at least its plan floor', () => {
    const run = computeBudgets({
      now: NOW,
      accountUsedToday: 0,
      previous: new Map(),
      stores: [store({ tenantId: 'off', active: false, usedToday: 10 })],
    });
    expect(run.held).toBe(0);
    expect(run.perStore.get('off')).toMatchObject({ floor: 500, share: 0, effective: 500 });
  });

  it('ignores a previous run from yesterday', () => {
    const run = computeBudgets({
      now: new Date('2026-11-24T21:00:00.000Z'),
      accountUsedToday: 60_000,
      stores: [store({ tenantId: 'A', usedToday: 60_000, lastHour: 1, sameHourYesterday: 0 })],
      previous: new Map([['A', { effective: 1_000, level: level('2026-11-23') }]]),
    });
    expect(run.perStore.get('A')?.effective).toBe(80_000);
  });
});

describe('nextLevel', () => {
  const point = (used: number, ms: number) => ({ used, effective: 1_000, floor: 100, now: at(ms) });

  it('notifies once on entering warn, and only over when both are crossed together', () => {
    let step = nextLevel(undefined, { used: 500, effective: 600, floor: 500, now: NOW });
    expect(step.notify).toBe('warn');
    expect(step.state.level).toBe('warn');
    step = nextLevel(step.state, { used: 500, effective: 600, floor: 500, now: at(60_000) });
    expect(step.notify).toBeNull();
    expect(step.state.level).toBe('warn');
    step = nextLevel(step.state, { used: 600, effective: 600, floor: 500, now: at(120_000) });
    expect(step.notify).toBe('over');
    expect(step.state.notified.warn).toBe(true);
    expect(budgetState(step.state.level)).toBe('over');
  });

  it('leaves warn after two low runs, with no time gate', () => {
    let step = nextLevel(undefined, { used: 500, effective: 600, floor: 500, now: NOW });
    step = nextLevel(step.state, { used: 0, effective: 600, floor: 500, now: at(1_000) });
    expect(step.state.level).toBe('warn');
    step = nextLevel(step.state, { used: 0, effective: 600, floor: 500, now: at(2_000) });
    expect(step.state.level).toBe('ok');
    expect(step.notify).toBeNull();
  });

  it('holds over through one low run and through two low runs inside 10 minutes, then leaves', () => {
    let step = nextLevel(undefined, point(1_000, 0));
    expect(step.notify).toBe('over');
    step = nextLevel(step.state, point(800, 60_000));
    expect(step.state.level).toBe('over');
    step = nextLevel(step.state, point(800, 120_000));
    expect(step.state.level).toBe('over');
    step = nextLevel(step.state, point(800, 600_000));
    expect(step.state.level).toBe('over');
    step = nextLevel(step.state, point(800, 660_000));
    expect(step.state.level).toBe('warn');
  });

  it('does not notify a second warn the same day, and a new UTC day starts clean', () => {
    let step = nextLevel(undefined, { used: 600, effective: 600, floor: 500, now: NOW });
    expect(step.notify).toBe('over');
    step = nextLevel(step.state, { used: 0, effective: 600, floor: 500, now: at(600_000) });
    expect(step.state.level).toBe('over');
    step = nextLevel(step.state, { used: 0, effective: 600, floor: 500, now: at(660_000) });
    expect(step.state.level).toBe('ok');
    expect(step.notify).toBeNull();
    step = nextLevel(step.state, { used: 500, effective: 600, floor: 500, now: at(720_000) });
    expect(step.notify).toBeNull();
    expect(step.state.level).toBe('warn');
    step = nextLevel(step.state, { used: 500, effective: 600, floor: 500, now: new Date('2026-11-25T12:00:00.000Z') });
    expect(step.notify).toBe('warn');
    expect(step.state.day).toBe('2026-11-25');
    expect(step.state.notified.over).toBe(false);
  });

  it('keeps info until the UTC day changes', () => {
    let step = nextLevel(undefined, { used: 200, effective: 1_000, floor: 100, now: NOW });
    expect(step.state.level).toBe('info');
    expect(step.notify).toBeNull();
    expect(budgetState(step.state.level)).toBe('ok');
    step = nextLevel(step.state, { used: 0, effective: 1_000, floor: 100, now: at(60_000) });
    expect(step.state.level).toBe('info');
  });

  it('lifts the warn line up to the floor', () => {
    expect(nextLevel(undefined, { used: 490, effective: 600, floor: 500, now: NOW }).state.level).toBe('ok');
    const entered = nextLevel(undefined, { used: 500, effective: 600, floor: 500, now: NOW });
    expect(entered.state.level).toBe('warn');
    expect(entered.notify).toBe('warn');
    expect(budgetState(entered.state.level)).toBe('warn');
  });
});

describe('aeSql', () => {
  const when = new Date('2026-11-24T15:30:00.000Z');

  it('weights every count and bounds the query at the hour 24 hours ago', () => {
    const sql = hourlyUsageSql(when);
    expect(sql).toContain('_sample_interval');
    expect(sql).toContain("toDateTime('2026-11-23 15:00:00')");
    expect(sql).toContain('FORMAT JSON');
    expect(() => hourlyUsageSql(when, 'Bad-Name')).toThrow(/dataset/);
  });

  it('parses string numbers and drops junk', () => {
    const rows = parseUsageRows({
      data: [
        { tenant: 'acme', hour: '2026-11-24 15:00:00', requests: '4', bot_requests: '1', errors_5xx: '0' },
        { tenant: 'acme', hour: 'not-a-time', requests: 1, bot_requests: 0, errors_5xx: 0 },
        { tenant: 'acme', hour: '2026-11-24 14:00:00', requests: 'nope', bot_requests: 0, errors_5xx: 0 },
      ],
    });
    expect(rows).toEqual([
      { tenant: 'acme', hourMs: Date.parse('2026-11-24T15:00:00Z'), requests: 4, botRequests: 1, errors5xx: 0 },
    ]);
    expect(parseUsageRows(null)).toEqual([]);
    expect(parseUsageRows('nope')).toEqual([]);
  });

  it('folds today, the busier of the last two hours, and the same hour yesterday', () => {
    const rows: HourRow[] = [
      { tenant: 'acme', hourMs: Date.parse('2026-11-23T15:00:00Z'), requests: 7, botRequests: 2, errors5xx: 1 },
      { tenant: 'acme', hourMs: Date.parse('2026-11-24T10:00:00Z'), requests: 3, botRequests: 1, errors5xx: 0 },
      { tenant: 'acme', hourMs: Date.parse('2026-11-24T14:00:00Z'), requests: 4, botRequests: 0, errors5xx: 1 },
      { tenant: 'acme', hourMs: Date.parse('2026-11-24T15:00:00Z'), requests: 9, botRequests: 3, errors5xx: 0 },
      { tenant: '_platform', hourMs: Date.parse('2026-11-24T15:00:00Z'), requests: 2, botRequests: 0, errors5xx: 0 },
    ];
    const folded = foldUsage(rows, when);
    expect(folded.get('acme')).toEqual({ usedToday: 16, lastHour: 9, sameHourYesterday: 7, botToday: 4, errorsToday: 1 });
    expect(folded.get('_platform')?.usedToday).toBe(2);
  });

  it('skips the call without credentials and reports http and network failures', async () => {
    const idle = vi.fn<typeof fetch>();
    await expect(queryUsage({}, 'SELECT 1', idle)).resolves.toEqual({ ok: false, reason: 'no_credentials' });
    expect(idle).not.toHaveBeenCalled();

    const ok = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [] }), { status: 200 }));
    const done = await queryUsage({ accountId: 'acct_1', apiToken: 'sekret' }, 'SELECT 1', ok);
    expect(done.ok).toBe(true);
    if (done.ok) expect(done.json).toEqual({ data: [] });
    const init = ok.mock.calls[0]?.[1];
    expect(String(ok.mock.calls[0]?.[0])).toBe('https://api.cloudflare.com/client/v4/accounts/acct_1/analytics_engine/sql');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sekret');

    const denied = vi.fn<typeof fetch>(async () => new Response('no', { status: 403 }));
    await expect(queryUsage({ accountId: 'acct_1', apiToken: 'sekret' }, 'SELECT 1', denied)).resolves.toEqual({
      ok: false,
      reason: 'http',
      status: 403,
    });

    const down = vi.fn<typeof fetch>(async () => {
      throw new Error('offline');
    });
    await expect(queryUsage({ accountId: 'acct_1', apiToken: 'sekret' }, 'SELECT 1', down)).resolves.toEqual({
      ok: false,
      reason: 'network',
    });
  });
});
