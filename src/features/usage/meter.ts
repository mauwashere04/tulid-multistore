/**
 * Per-store request meter. One Analytics Engine point per request that reaches
 * middleware. `writeDataPoint` is synchronous and returns void; Cloudflare sends
 * the write after the response, so nothing here is awaited.
 *
 * Dataset schema (R4's SQL reads these columns in this order):
 *   index1   tenant id, or `_platform` when the request has no store
 *   blob1    route class
 *   blob2    path template
 *   blob3    status class (`1xx` … `5xx`)
 *   blob4    bot class
 *   blob5    HTTP method, uppercased, at most 8 characters
 *   double1  1 (one request)
 *   double2  duration in milliseconds, rounded, never negative
 */

export interface UsageDataset {
  writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void;
}

export type BotClass = 'human' | 'search' | 'ai' | 'seo' | 'monitor' | 'tool' | 'bot';

const AI_UA = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|CCBot|PerplexityBot|Perplexity-User|Bytespider|Amazonbot|meta-externalagent|cohere-ai|Diffbot|YouBot|MistralAI-User/i;
const SEARCH_UA = /Googlebot|bingbot|Slurp|DuckDuckBot|Baiduspider|YandexBot|Applebot|PetalBot|SeznamBot/i;
const SEO_UA = /AhrefsBot|SemrushBot|MJ12bot|DotBot|BLEXBot|DataForSeoBot|Screaming Frog/i;
const MONITOR_UA = /UptimeRobot|Pingdom|StatusCake|BetterUptime|Better Uptime/i;
const TOOL_UA = /curl\/|Wget\/|python-requests|python-urllib|aiohttp|Go-http-client|node-fetch|undici|axios\/|okhttp|Java\/|libwww-perl|HeadlessChrome|PhantomJS/i;
const BOT_UA = /bot|crawl|spider|scrape/i;

/** First match wins. A missing or empty user agent is a tool. */
export function classifyBot(userAgent: string | null): BotClass {
  if (!userAgent) return 'tool';
  if (AI_UA.test(userAgent)) return 'ai';
  if (SEARCH_UA.test(userAgent)) return 'search';
  if (SEO_UA.test(userAgent)) return 'seo';
  if (MONITOR_UA.test(userAgent)) return 'monitor';
  if (TOOL_UA.test(userAgent)) return 'tool';
  if (BOT_UA.test(userAgent)) return 'bot';
  return 'human';
}

export type RouteClass = 'storefront' | 'admin' | 'api' | 'hook' | 'auth' | 'checkout' | 'op' | 'platform' | 'other';

const AUTH_PATH = /^\/(?:app|op|account)\/(?:login|code|forgot|reset|verify|logout)(?:\/|$)/;

/** Route class. Auth and checkout win over the address area. */
export function routeClass(input: { addressKind: string | null; area: string | null; path: string }): RouteClass {
  const path = input.path.split('?')[0] ?? '';
  if (AUTH_PATH.test(path)) return 'auth';
  if (path === '/checkout' || path.startsWith('/checkout/') || path === '/api/checkout' || path.startsWith('/api/checkout/') || path === '/pay' || path.startsWith('/pay/')) {
    return 'checkout';
  }
  if (input.addressKind === 'operator') return 'op';
  if (input.addressKind === 'platform-signin' || input.addressKind === 'landing' || input.addressKind === 'platform-robots') return 'platform';
  if (input.area === 'hook') return 'hook';
  if (input.area === 'admin') return 'admin';
  if (input.area === 'api') return 'api';
  if (input.area === 'store') return 'storefront';
  return 'other';
}

const SLUG_PARENT = new Set(['products', 'categories', 'pages', 'blog', 'collections', 'orders', 's']);
const DIGITS = /^\d+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX = /^[0-9a-f]{16,}$/i;
const PUBLIC_ID = /^[a-z]{2,6}_[A-Za-z0-9]{6,}$/;

/** A short, low-cardinality path. Dynamic segments become `:slug` or `:id`. */
export function pathTemplate(path: string): string {
  const bare = (path.split('?')[0] ?? '').trim();
  if (bare === '' || bare === '/') return '/';
  const parts = bare.split('/').filter((part) => part.length > 0).slice(0, 4);
  const named = parts.map((part, index) => {
    const parent = index > 0 ? parts[index - 1] ?? '' : '';
    if (SLUG_PARENT.has(parent)) return ':slug';
    if (DIGITS.test(part) || UUID.test(part) || LONG_HEX.test(part) || PUBLIC_ID.test(part)) return ':id';
    return part;
  });
  const template = `/${named.join('/')}`;
  return template.length > 80 ? template.slice(0, 80) : template;
}

export function statusClass(status: number): '1xx' | '2xx' | '3xx' | '4xx' | '5xx' {
  if (status < 200) return '1xx';
  if (status < 300) return '2xx';
  if (status < 400) return '3xx';
  if (status < 500) return '4xx';
  return '5xx';
}

export interface UsageSample {
  tenantId: string | null;
  route: RouteClass;
  template: string;
  status: number;
  bot: BotClass;
  method: string;
  durationMs: number;
}

/** The point written for one request, in the dataset's column order. */
export function usagePoint(sample: UsageSample): { indexes: string[]; blobs: string[]; doubles: number[] } {
  return {
    indexes: [sample.tenantId ?? '_platform'],
    blobs: [sample.route, sample.template, statusClass(sample.status), sample.bot, sample.method.toUpperCase().slice(0, 8)],
    doubles: [1, Math.max(0, Math.round(sample.durationMs))],
  };
}

let usageFailureLogged = false;

/** Write one point. A missing binding or a throwing write never reaches the request. */
export function recordUsage(dataset: UsageDataset | undefined, sample: UsageSample): void {
  if (!dataset) return;
  try {
    dataset.writeDataPoint(usagePoint(sample));
  } catch {
    if (usageFailureLogged) return;
    usageFailureLogged = true;
    console.error(JSON.stringify({ event: 'usage_meter_failed' }));
  }
}

export interface MeterDeps {
  enabled(): boolean;
  dataset(): UsageDataset | undefined;
  now(): number;
}

/** A structural subset of the middleware context. The real context is passed as-is. */
export interface MeterRequest {
  request: Request;
  locals: {
    address?: { kind: string; area?: string; inner?: string };
    tenant?: { id: string };
  };
}

/**
 * Count one request when the flag is on. The flag is read first; off does no
 * other work. The write happens after `next` and is not awaited. The same
 * Response is returned. A throw from `next` is counted as 500 and rethrown.
 */
export async function meterRequest(deps: MeterDeps, ctx: MeterRequest, next: () => Promise<Response>): Promise<Response> {
  if (!deps.enabled()) return next();
  const start = deps.now();
  let response: Response | undefined;
  try {
    response = await next();
    return response;
  } finally {
    const address = ctx.locals.address;
    const path = address?.inner ?? new URL(ctx.request.url).pathname;
    recordUsage(deps.dataset(), {
      tenantId: ctx.locals.tenant?.id ?? null,
      route: routeClass({ addressKind: address?.kind ?? null, area: address?.area ?? null, path }),
      template: pathTemplate(path),
      status: response?.status ?? 500,
      bot: classifyBot(ctx.request.headers.get('user-agent')),
      method: ctx.request.method,
      durationMs: deps.now() - start,
    });
  }
}
