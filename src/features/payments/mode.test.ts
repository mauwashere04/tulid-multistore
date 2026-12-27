import { describe, expect, it } from 'vitest';
import { isOpenNodeSandboxUrl, opennodeRailMode, paypalRailMode } from './mode';

const sources = import.meta.glob(['/src/pages/app/settings/payments.astro'], {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;
const page = sources['/src/pages/app/settings/payments.astro'];

describe('PayPal card mode', () => {
  it('shows Sandbox, not Live, when installed in the sandbox environment', () => {
    expect(paypalRailMode(true, 'sandbox')).toEqual({
      tone: 'wa',
      badge: 'Sandbox',
      detail: 'Sandbox (test mode — no real charges)',
    });
  });

  it('shows Live only when installed in the live environment', () => {
    expect(paypalRailMode(true, 'live')).toEqual({ tone: 'ok', badge: 'Live', detail: 'Live (accepting real payments)' });
  });

  it('shows Not live until the credentials are added, whatever the environment', () => {
    for (const env of ['sandbox', 'live']) {
      expect(paypalRailMode(false, env)).toEqual({
        tone: 'wa',
        badge: 'Not live',
        detail: 'Add the client ID and secret to go live',
      });
    }
  });
});

describe('OpenNode card mode', () => {
  it('treats the dev/sandbox API URL as test mode', () => {
    expect(isOpenNodeSandboxUrl('https://dev-api.opennode.com')).toBe(true);
    expect(isOpenNodeSandboxUrl('https://SANDBOX.example.com')).toBe(true);
    expect(isOpenNodeSandboxUrl('')).toBe(false);
    expect(isOpenNodeSandboxUrl('https://api.opennode.com')).toBe(false);
    expect(opennodeRailMode(true, 'https://dev-api.opennode.com')).toEqual({
      tone: 'wa',
      badge: 'Sandbox',
      detail: 'Sandbox (test mode)',
    });
  });

  it('shows Live for the live API (blank URL) and Not live without a key', () => {
    expect(opennodeRailMode(true, '')).toEqual({ tone: 'ok', badge: 'Live', detail: 'Live' });
    expect(opennodeRailMode(false, 'https://dev-api.opennode.com').badge).toBe('Not live');
  });
});

describe('Settings > Payments page', () => {
  it('renders the PayPal and OpenNode badges from the mode helpers, never a hard-coded Live', () => {
    expect(page).toContain('paypalRailMode(pmMap.paypal.installed, payments.paypalEnv)');
    expect(page).toContain('opennodeRailMode(pmMap.opennode.installed, payments.opennodeApiUrl)');
    expect(page).toContain('<Badge tone={paypalMode.tone}>{paypalMode.badge}</Badge>');
    expect(page).toContain('<p class="d">{paypalMode.detail}</p>');
    expect(page).toContain('<Badge tone={opennodeMode.tone}>{opennodeMode.badge}</Badge>');
    expect(page).not.toMatch(/pmMap\.paypal\.installed \? <Badge tone="ok">Live/);
    expect(page).not.toMatch(/pmMap\.opennode\.installed \? <Badge tone="ok">Live/);
  });

  it('keeps the Dev only demo card and the non-fading form errors', () => {
    expect(page).toContain('<Badge tone="wa">Dev only</Badge>');
    expect(page).toContain("<FormErrors items={[{ label: 'Settings', message: validationError }]} />");
  });
});
