import { describe, expect, it } from 'vitest';
import {
  nextOrderStatus,
  parseSupplierColumns,
  supplierTable,
  tableToCsv,
  tableToXlsx,
  type SupplierLine,
} from './supplierExport';

const line: SupplierLine = {
  orderRef: 'ord-1',
  email: 'buyer@example.test',
  sku: 'fake-mug',
  name: 'FAKE Mug',
  quantity: 2,
  lineTotal: '24.00',
  status: 'paid',
};

describe('supplier column map', () => {
  it('uses a store map and drops unknown fields', () => {
    const columns = parseSupplierColumns('[{"header":"Code","field":"sku"},{"header":"No","field":"nope"},{"header":"Count","field":"quantity"}]');
    const table = supplierTable([line], columns);
    expect(table.headers).toEqual(['Code', 'Count']);
    expect(table.rows).toEqual([['fake-mug', '2']]);
  });

  it('falls back when the map is empty or broken', () => {
    expect(parseSupplierColumns('not-json')[0]).toEqual({ header: 'Order', field: 'order_ref' });
    expect(parseSupplierColumns('[]')[0].field).toBe('order_ref');
  });
});

describe('supplier files', () => {
  const table = supplierTable([line], parseSupplierColumns(null));

  it('writes a csv row', () => {
    const csv = tableToCsv(table);
    expect(csv.split('\r\n')[0]).toContain('SKU');
    expect(csv).toContain('fake-mug');
    expect(csv).toContain('buyer@example.test');
  });

  it('writes an xlsx zip that contains the sku', () => {
    const bytes = tableToXlsx(table);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('fake-mug');
    expect(text).toContain('SKU');
  });
});

describe('order status', () => {
  it('pays a created order once', () => {
    expect(nextOrderStatus('pending', 'pay')).toBe('paid');
    expect(nextOrderStatus('paid', 'pay')).toBeNull();
    expect(nextOrderStatus('refunded', 'pay')).toBeNull();
  });
});
