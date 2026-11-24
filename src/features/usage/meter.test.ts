import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyBot,
  meterRequest,
  pathTemplate,
  recordUsage,
  routeClass,
  usagePoint,
  type BotClass,
  type RouteClass,
  type UsageDataset,
  type UsageSample,
} from './meter';

const sample = (over: Partial<UsageSample> = {}): UsageSample => ({
  tenantId: 'ten_acme',
  route: 'storefront',
  template: '/',
  status: 200,
  bot: 'human',
  method: 'GET',
  durationMs: 12,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('classifyBot', () => {
  it.each<[string | null, BotClass]>([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'human'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1', 'human'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'search'],
    ['Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)', 'search'],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)', 'ai'],
    ['Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +https://anthropic.com)', 'ai'],
    ['Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)', 'seo'],
    ['Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)', 'seo'],
    ['Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)', 'monitor'],
    ['Pingdom.com_bot_version_1.4_(http://www.pingdom.com/)', 'monitor'],
    [null, 'tool'],
    ['', 'tool'],
    ['curl/8.4.0', 'tool'],
    ['python-requests/2.31.0', 'tool'],
    ['FooCrawler/1.0', 'bot'],
    ['SomeSpider/2.0', 'bot'],
  ])('classifies %j as %s', (ua, expected) => {
    expect(classifyBot(ua)).toBe(expected);
  });
});

describe('routeClass', () => {
  it.each<[string | null, string | null, string, RouteClass]>([
    ['tenant', 'admin', '/app/login', 'auth'],
    ['tenant', 'api', '/api/checkout', 'checkout'],
    ['tenant', 'store', '/checkout', 'checkout'],
    ['tenant', 'store', '/pay/order_1', 'checkout'],
    ['operator', null, '/op', 'op'],
    ['operator', null, '/op/login', 'auth'],
    ['platform-signin', null, '/app', 'platform'],
    ['landing', null, '/', 'platform'],
    ['platform-robots', null, '/robots.txt', 'platform'],
    ['tenant', 'hook', '/hooks/stripe', 'hook'],
    ['tenant', 'admin', '/app/orders', 'admin'],
    ['tenant', 'api', '/api/products', 'api'],
    ['tenant', 'store', '/', 'storefront'],
    [null, null, '/nope', 'other'],
  ])('kind %j area %j path %s is %s', (addressKind, area, path, expected) => {
    expect(routeClass({ addressKind, area, path })).toBe(expected);
  });
});

describe('pathTemplate', () => {
  it('replaces store and product slugs and drops the query', () => {
    expect(pathTemplate('/s/acme/products/red-shoe?x=1')).toBe('/s/:slug/products/:slug');
  });

  it('replaces a public id', () => {
    expect(pathTemplate('/api/popups/pop_ab12cd34/signup')).toBe('/api/popups/:id/signup');
  });

  it('replaces digits, a UUID, and keeps at most 4 segments', () => {
    expect(pathTemplate('/files/987654')).toBe('/files/:id');
    expect(pathTemplate('/media/550e8400-e29b-41d4-a716-446655440000/raw')).toBe('/media/:id/raw');
    expect(pathTemplate('/a/b/c/d/e/f?x=1')).toBe('/a/b/c/d');
  });

  it('turns an empty path into / and caps the length', () => {
    expect(pathTemplate('')).toBe('/');
    expect(pathTemplate(`/${'a'.repeat(90)}`).length).toBeLessThanOrEqual(80);
  });
});

describe('usagePoint', () => {
  it('writes the dataset columns in order', () => {
    expect(usagePoint(sample())).toEqual({
      indexes: ['ten_acme'],
      blobs: ['storefront', '/', '2xx', 'human', 'GET'],
      doubles: [1, 12],
    });
  });

  it('uses _platform for a missing tenant and clamps the duration', () => {
    expect(usagePoint(sample({ tenantId: null, durationMs: -4.2, method: 'delete', status: 404 })).indexes).toEqual(['_platform']);
    expect(usagePoint(sample({ durationMs: -4.2 })).doubles).toEqual([1, 0]);
    expect(usagePoint(sample({ durationMs: 3.6, method: 'post' })).doubles[1]).toBe(4);
    expect(usagePoint(sample({ method: 'post' })).blobs[4]).toBe('POST');
  });
});

describe('recordUsage', () => {
  it('does nothing when the binding is missing', () => {
    expect(recordUsage(undefined, sample())).toBeUndefined();
  });

  it('returns undefined and logs a throwing write once', () => {
    const writeDataPoint = vi.fn<UsageDataset['writeDataPoint']>(() => {
      throw new Error('full');
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = recordUsage({ writeDataPoint }, sample());
    const second = recordUsage({ writeDataPoint }, sample());
    expect(first).toBeUndefined();
    expect(second).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(JSON.stringify({ event: 'usage_meter_failed' }));
  });
});

describe('meterRequest', () => {
  const request = new Request('https://shop.example/s/acme/products/red-shoe?x=1', {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
  });
  const locals = {
    address: { kind: 'tenant', area: 'store', inner: '/products/red-shoe' },
    tenant: { id: 'ten_acme' },
  };

  it('does no work when the flag is off and returns the same response', async () => {
    const response = new Response('ok', { status: 200 });
    const next = vi.fn<() => Promise<Response>>(async () => response);
    const dataset = vi.fn<() => UsageDataset | undefined>();
    const now = vi.fn<() => number>();
    const out = await meterRequest({ enabled: () => false, dataset, now }, { request, locals }, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(dataset).not.toHaveBeenCalled();
    expect(now).not.toHaveBeenCalled();
    expect(out).toBe(response);
  });

  it('writes one point from the tenant address after next resolves', async () => {
    const response = new Response('ok', { status: 201 });
    const next = vi.fn<() => Promise<Response>>(async () => response);
    const writeDataPoint = vi.fn<UsageDataset['writeDataPoint']>();
    const times = [1000, 1025];
    let tick = 0;
    const out = await meterRequest(
      { enabled: () => true, dataset: () => ({ writeDataPoint }), now: () => times[tick++] ?? 1025 },
      { request, locals },
      next,
    );
    expect(out).toBe(response);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint).toHaveBeenCalledWith({
      indexes: ['ten_acme'],
      blobs: ['storefront', '/products/:slug', '2xx', 'human', 'GET'],
      doubles: [1, 25],
    });
    expect(writeDataPoint.mock.results[0]?.value).toBeUndefined();
  });

  it('counts a rejected next as 5xx and rethrows, without awaiting the write', async () => {
    const writeDataPoint = vi.fn<UsageDataset['writeDataPoint']>(() => undefined);
    const next = vi.fn<() => Promise<Response>>(async () => {
      throw new Error('boom');
    });
    await expect(
      meterRequest({ enabled: () => true, dataset: () => ({ writeDataPoint }), now: () => 5 }, { request, locals: {} }, next),
    ).rejects.toThrow('boom');
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    expect(writeDataPoint.mock.calls[0]?.[0]?.blobs?.[2]).toBe('5xx');
    expect(writeDataPoint.mock.calls[0]?.[0]?.indexes).toEqual(['_platform']);
  });
});
