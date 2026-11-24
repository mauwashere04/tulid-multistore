import { afterEach, describe, expect, it, vi } from 'vitest';
import { turnstileDecision, turnstileWidget } from './authTurnstile';
import { anonymousRateLimitKey, rateLimitBucket } from './rateLimit';
import { codeRequestBody } from './signinPages';
import { turnstileVerdict } from './turnstile';

const SECRET = 'test-secret';

afterEach(() => vi.unstubAllGlobals());

describe('turnstileVerdict', () => {
  it('returns pass when siteverify says success', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })));
    expect(await turnstileVerdict('tok', SECRET)).toBe('pass');
  });

  it('returns fail when siteverify says success is false', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: false }), { status: 200 })));
    expect(await turnstileVerdict('tok', SECRET)).toBe('fail');
  });

  it('returns fail on a missing token without calling siteverify', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await turnstileVerdict('', SECRET)).toBe('fail');
    expect(await turnstileVerdict(null, SECRET)).toBe('fail');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns unavailable when siteverify cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    expect(await turnstileVerdict('tok', SECRET)).toBe('unavailable');
  });

  it('returns unavailable on a 5xx response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })));
    expect(await turnstileVerdict('tok', SECRET)).toBe('unavailable');
  });

  it('returns fail on any other non-ok status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad', { status: 400 })));
    expect(await turnstileVerdict('tok', SECRET)).toBe('fail');
  });

  it('returns unavailable when siteverify does not answer before the timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return;
      const abort = () => reject(signal.reason ?? new Error('aborted'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    })));
    await expect(turnstileVerdict('tok', SECRET, null, 20)).resolves.toBe('unavailable');
  });

  it('posts the secret, the token, and the connecting IP', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await turnstileVerdict('tok', SECRET, '1.2.3.4');
    const [, init] = fetchMock.mock.calls[0]!;
    const body = (init as RequestInit | undefined)?.body?.toString() ?? '';
    expect(body).toContain('secret=test-secret');
    expect(body).toContain('response=tok');
    expect(body).toContain('remoteip=1.2.3.4');
  });
});

describe('turnstileDecision', () => {
  const both = ['customer', 'admin'] as const;

  it('passes when protection is off', () => {
    for (const audience of both) {
      expect(turnstileDecision(audience, { enabled: false, hasSecret: false, verdict: null })).toBe('pass');
    }
  });

  it('fails both audiences when protection is on and the secret is missing', () => {
    for (const audience of both) {
      expect(turnstileDecision(audience, { enabled: true, hasSecret: false, verdict: null })).toBe('fail');
    }
  });

  it('passes a successful verdict and fails an invalid one', () => {
    for (const audience of both) {
      expect(turnstileDecision(audience, { enabled: true, hasSecret: true, verdict: 'pass' })).toBe('pass');
      expect(turnstileDecision(audience, { enabled: true, hasSecret: true, verdict: 'fail' })).toBe('fail');
    }
  });

  it('lets an admin through an outage and stops a customer', () => {
    const opts = { enabled: true, hasSecret: true, verdict: 'unavailable' as const };
    expect(turnstileDecision('admin', opts)).toBe('pass');
    expect(turnstileDecision('customer', opts)).toBe('fail');
  });
});

describe('turnstileWidget', () => {
  it('renders nothing without a site key', () => {
    expect(turnstileWidget(null)).toBe('');
    expect(turnstileWidget('')).toBe('');
    expect(turnstileWidget(undefined)).toBe('');
  });

  it('escapes the site key and loads the script once', () => {
    const html = turnstileWidget('site"key');
    expect(html).toContain('data-sitekey="site&quot;key"');
    expect(html).toContain('data-action="signin"');
    expect(html.match(/api\.js/g)).toHaveLength(1);
  });
});

describe('codeRequestBody', () => {
  const plain = [
    '<form method="POST" action="/account/login">',
    '<label class="auth-label" for="email">Email</label><input class="auth-input" id="email" name="email" type="email" required autofocus autocomplete="email" maxlength="254">',
    '<button class="auth-btn" type="submit" name="intent" value="code">Email me a code</button>',
    '</form>',
    '<p class="auth-fine">Codes last 10 minutes.</p>',
  ].join('');

  it('renders the same form when no site key is passed', () => {
    expect(codeRequestBody({ action: '/account/login' })).toBe(plain);
  });

  it('puts the widget inside the form, before the button', () => {
    const html = codeRequestBody({ action: '/account/login', turnstileSiteKey: 'site"key' });
    const form = html.slice(html.indexOf('<form'), html.indexOf('</form>'));
    expect(form).toContain('data-sitekey="site&quot;key"');
    expect(form.indexOf('cf-turnstile')).toBeLessThan(form.indexOf('<button'));
  });
});

describe('edge limiter', () => {
  it('puts popup signup posts in the auth bucket', () => {
    expect(rateLimitBucket('POST', '/api/popups/pop_abc/signup')).toBe('auth');
    expect(rateLimitBucket('GET', '/api/popups/pop_abc/signup')).toBeNull();
    expect(rateLimitBucket('POST', '/api/popups/pop_abc')).toBeNull();
  });

  it('names the store in the key and keeps the hostname when there is no store', () => {
    const request = new Request('https://shop.example/app/login', {
      headers: { 'CF-Connecting-IP': '203.0.113.7' },
    });
    expect(anonymousRateLimitKey(request, '/app/login', 'acme')).toBe('acme:/app/login:203.0.113.7');
    expect(anonymousRateLimitKey(request, '/app/login', 'beta')).toBe('beta:/app/login:203.0.113.7');
    expect(anonymousRateLimitKey(request, '/app/login')).toBe('shop.example:/app/login:203.0.113.7');
    expect(anonymousRateLimitKey(request, '/app/login', null)).toBe('shop.example:/app/login:203.0.113.7');
  });
});
