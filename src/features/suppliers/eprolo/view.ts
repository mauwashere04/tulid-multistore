import type { SupplierOrder } from './store';

/** What the order page shows for EPROLO, from the supplier_orders row and how many lines are linked. Pure. */
export interface SupplierOrderView {
  tone: 'ok' | 'wa' | 'er' | 'neutral';
  label: string;
  detail: string | null;
  /** The button to offer, if any. */
  action: 'push' | 'retry' | null;
}

export function supplierOrderView(input: {
  row: Pick<SupplierOrder, 'status' | 'external_order_id' | 'last_error' | 'tracking_number' | 'tracking_company'> | null;
  linkedLines: number;
  totalLines: number;
  demo: boolean;
  paid: boolean;
}): SupplierOrderView {
  const { row } = input;
  if (row?.status === 'shipped') {
    const carrier = row.tracking_company ? `${row.tracking_company} ` : '';
    return { tone: 'ok', label: 'Shipped', detail: row.tracking_number ? `${carrier}${row.tracking_number}` : null, action: null };
  }
  if (row?.status === 'pushed') {
    return { tone: 'ok', label: row.external_order_id ? `Pushed (#${row.external_order_id})` : 'Pushed', detail: null, action: null };
  }
  if (row?.status === 'pending') return { tone: 'wa', label: 'Pushing…', detail: null, action: null };
  if (input.demo) return { tone: 'neutral', label: 'Not sent (demo order)', detail: null, action: null };
  if (input.linkedLines === 0) return { tone: 'neutral', label: 'Not linked', detail: null, action: null };
  const partial =
    input.linkedLines < input.totalLines ? `${input.linkedLines} of ${input.totalLines} lines are linked to EPROLO.` : null;
  if (row?.status === 'failed') {
    return { tone: 'er', label: `Failed: ${row.last_error ?? 'unknown error'}`, detail: partial, action: input.paid ? 'retry' : null };
  }
  return { tone: 'wa', label: 'Not pushed', detail: partial, action: input.paid ? 'push' : null };
}
