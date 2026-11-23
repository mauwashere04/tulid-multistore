import { describe, expect, it } from 'vitest';
import { summarizeStores, type StoreFact } from './dashboard';

const money = (cents: number, currency: string) => `${currency.toUpperCase()} ${cents}`;

const row = (patch: Partial<StoreFact>): StoreFact => ({
  status: 'active',
  currency: 'usd',
  orders: 0,
  salesCents: 0,
  name: 'Alpha',
  ...patch,
});

describe('operator store KPIs', () => {
  it('uses zeros when there are no stores', () => {
    const kpis = summarizeStores([], money);
    expect(kpis.map((kpi) => kpi.value)).toEqual(['0', '0', '0', '0']);
    expect(kpis[3]?.value).not.toContain('₱');
  });

  it('sums sales only when every store uses the same currency', () => {
    const kpis = summarizeStores(
      [row({ orders: 2, salesCents: 500 }), row({ name: 'Beta', orders: 1, salesCents: 250 })],
      money,
    );
    expect(kpis[0]?.value).toBe('2');
    expect(kpis[3]).toMatchObject({ label: 'Store sales, 30 days', value: 'USD 750', delta: '3 paid orders' });
  });

  it('does not add dollars to pesos', () => {
    const kpis = summarizeStores(
      [row({ orders: 2, salesCents: 500 }), row({ name: 'Beta', currency: 'php', orders: 4, salesCents: 900 })],
      money,
    );
    expect(kpis[3]).toMatchObject({ label: 'Paid orders, 30 days', value: '6', delta: 'More than one currency' });
    expect(kpis[3]?.value).not.toContain('500');
  });

  it('counts live, setup and suspended from the rows', () => {
    const kpis = summarizeStores(
      [
        row({ status: 'active' }),
        row({ status: 'provisioning', name: 'Kape' }),
        row({ status: 'suspended', name: 'North' }),
      ],
      money,
    );
    expect(kpis[0]?.value).toBe('1');
    expect(kpis[1]).toMatchObject({ value: '1', delta: 'Kape' });
    expect(kpis[2]).toMatchObject({ value: '1', down: true });
  });
});
