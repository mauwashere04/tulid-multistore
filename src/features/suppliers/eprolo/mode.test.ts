import { describe, expect, it } from 'vitest';
import { EPROLO_SANDBOX_KEY, EPROLO_SANDBOX_SECRET } from './client';
import { eproloCredentials, eproloStatus, parseEproloSettings } from './mode';
import { supplierOrderView } from './view';

describe('Settings > Suppliers badge', () => {
  it('is Not connected while EPROLO is off', () => {
    expect(eproloStatus({ enabled: false, mode: 'live' }, true).badge).toBe('Not connected');
    expect(eproloStatus({ enabled: false, mode: 'sandbox' }, false).badge).toBe('Not connected');
  });

  it('is Sandbox in sandbox mode, keys or not', () => {
    expect(eproloStatus({ enabled: true, mode: 'sandbox' }, false)).toMatchObject({ badge: 'Sandbox', tone: 'wa' });
    expect(eproloStatus({ enabled: true, mode: 'sandbox' }, true)).toMatchObject({ badge: 'Sandbox', tone: 'wa' });
  });

  it('is Live only in live mode with both keys stored', () => {
    expect(eproloStatus({ enabled: true, mode: 'live' }, true)).toMatchObject({ badge: 'Live', tone: 'ok' });
    expect(eproloStatus({ enabled: true, mode: 'live' }, false).badge).toBe('Not connected');
  });
});

describe('EPROLO settings and credentials', () => {
  it('defaults to sandbox, off, no auto-push', () => {
    expect(parseEproloSettings(() => undefined)).toEqual({ enabled: false, autoPush: false, mode: 'sandbox', webhookUrl: null });
  });

  it('reads the stored rows', () => {
    const rows: Record<string, string> = {
      eprolo_enabled: '1',
      eprolo_auto_push: '1',
      eprolo_mode: 'live',
      eprolo_webhook_url: 'https://s.example/hooks/eprolo',
    };
    expect(parseEproloSettings((k) => rows[k])).toEqual({
      enabled: true,
      autoPush: true,
      mode: 'live',
      webhookUrl: 'https://s.example/hooks/eprolo',
    });
  });

  it('sandbox always signs with the published test keys; live needs both saved keys', () => {
    expect(eproloCredentials('sandbox', 'mine', 'secret')).toEqual({ apiKey: EPROLO_SANDBOX_KEY, apiSecret: EPROLO_SANDBOX_SECRET });
    expect(eproloCredentials('live', 'mine', 'secret')).toEqual({ apiKey: 'mine', apiSecret: 'secret' });
    expect(eproloCredentials('live', 'mine', null)).toBeNull();
  });
});

describe('order page EPROLO status', () => {
  const base = { row: null, linkedLines: 1, totalLines: 1, demo: false, paid: true };

  it('offers Push for a linked, paid, unpushed order', () => {
    expect(supplierOrderView(base)).toMatchObject({ label: 'Not pushed', action: 'push' });
  });

  it('shows Not linked and Demo without a button', () => {
    expect(supplierOrderView({ ...base, linkedLines: 0 })).toMatchObject({ label: 'Not linked', action: null });
    expect(supplierOrderView({ ...base, demo: true })).toMatchObject({ action: null });
  });

  it('shows Pushed (#id), Failed: error with Retry, and Shipped', () => {
    const row = { external_order_id: '9200', last_error: null, tracking_number: null, tracking_company: null };
    expect(supplierOrderView({ ...base, row: { ...row, status: 'pushed' } })).toMatchObject({ label: 'Pushed (#9200)', action: null });
    expect(
      supplierOrderView({ ...base, row: { ...row, status: 'failed', last_error: 'EPROLO error 1003: sign error' } }),
    ).toMatchObject({ label: 'Failed: EPROLO error 1003: sign error', action: 'retry', tone: 'er' });
    expect(
      supplierOrderView({ ...base, row: { ...row, status: 'shipped', tracking_number: '1Z9', tracking_company: 'UPS' } }),
    ).toMatchObject({ label: 'Shipped', detail: 'UPS 1Z9', action: null });
  });
});
