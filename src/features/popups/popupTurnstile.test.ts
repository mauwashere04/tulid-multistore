import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { throttleIpKey } from '../auth/throttle';
import { turnstileVerdict } from '../auth/turnstile';
import { POPUP_SCRIPT } from '../storefront/controls/popupScript';
import { POPUP_BOT_CHECK, popupTurnstileOk } from './turnstile';

afterEach(() => vi.unstubAllGlobals());

const requestFor = (ip: string) => new Request('https://store.example/app/login', { headers: { 'cf-connecting-ip': ip } });

describe('popupTurnstileOk', () => {
  it('passes without calling siteverify when Turnstile is off', async () => {
    const verify = vi.fn<typeof turnstileVerdict>();
    await expect(popupTurnstileOk({ enabled: false, secret: 'sec', token: 'tok', ip: '203.0.113.8', verify })).resolves.toBe(true);
    expect(verify).not.toHaveBeenCalled();
  });

  it('fails closed when the secret is missing and does not call siteverify', async () => {
    const verify = vi.fn<typeof turnstileVerdict>();
    await expect(popupTurnstileOk({ enabled: true, secret: null, token: 'tok', ip: '203.0.113.8', verify })).resolves.toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });

  it('passes a successful verdict and refuses a failed one', async () => {
    const pass = vi.fn<typeof turnstileVerdict>(async () => 'pass');
    const fail = vi.fn<typeof turnstileVerdict>(async () => 'fail');
    await expect(popupTurnstileOk({ enabled: true, secret: 'sec', token: 'tok', ip: '203.0.113.8', verify: pass })).resolves.toBe(true);
    await expect(popupTurnstileOk({ enabled: true, secret: 'sec', token: 'tok', ip: '203.0.113.8', verify: fail })).resolves.toBe(false);
  });

  it('fails closed when siteverify is unavailable', async () => {
    const verify = vi.fn<typeof turnstileVerdict>(async () => 'unavailable');
    await expect(popupTurnstileOk({ enabled: true, secret: 'sec', token: 'tok', ip: null, verify })).resolves.toBe(false);
  });

  it('sends the token, secret and IP, and an empty token as null', async () => {
    const verify = vi.fn<typeof turnstileVerdict>(async () => 'pass');
    await popupTurnstileOk({ enabled: true, secret: 'sec', token: 'tok', ip: '203.0.113.8', verify });
    expect(verify).toHaveBeenCalledWith('tok', 'sec', '203.0.113.8');
    await popupTurnstileOk({ enabled: true, secret: 'sec', token: '', ip: '203.0.113.8', verify });
    expect(verify).toHaveBeenCalledWith(null, 'sec', '203.0.113.8');
  });
});

describe('throttleIpKey on loopback in local dev', () => {
  it('ignores loopback addresses and still keys a public one', async () => {
    expect(await throttleIpKey(requestFor('127.0.0.1'))).toBeNull();
    expect(await throttleIpKey(requestFor('127.8.9.10'))).toBeNull();
    expect(await throttleIpKey(requestFor('::1'))).toBeNull();
    expect(await throttleIpKey(requestFor('::ffff:127.0.0.1'))).toBeNull();
    expect(await throttleIpKey(requestFor('203.0.113.8'))).toMatch(/^[0-9a-f]{32}$/);
    expect(await throttleIpKey(requestFor('128.0.0.1'))).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe('popup Turnstile wiring', () => {
  it('keeps the popup script valid and names the widget hooks', () => {
    expect(() => new Function(POPUP_SCRIPT)).not.toThrow();
    expect(POPUP_SCRIPT).toContain('data-popup-turnstile');
    expect(POPUP_SCRIPT).toContain('cf-turnstile-response');
    expect(POPUP_SCRIPT).toContain('getResponse');
    expect(POPUP_SCRIPT).toContain('reset');
  });

  it('clears the local counters before a reused e2e database', () => {
    const source = readFileSync(new URL('../../../e2e/support/start-server.mjs', import.meta.url), 'utf8');
    expect(source).toContain('DELETE FROM auth_throttle;');
    expect(source).toContain('DELETE FROM auth_codes;');
    expect(source).toContain('DELETE FROM popup_signup_limits;');
    expect(source).toContain('DELETE FROM email_daily_sends;');
    expect(source).toContain('--local');
  });

  it('returns POPUP_BOT_CHECK from the signup route', () => {
    const source = readFileSync(new URL('../../pages/api/popups/[id]/signup.ts', import.meta.url), 'utf8');
    expect(source).toContain('popupTurnstileOk');
    expect(source).toContain('POPUP_BOT_CHECK');
    expect(POPUP_BOT_CHECK).toBe('Please complete the security check and try again.');
  });
});
