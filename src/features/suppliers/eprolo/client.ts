import { md5 } from './md5';

/**
 * EPROLO Open API client (https://openapi.eprolo.com/). Pure: no Workers imports, `fetch` and the clock are
 * injectable, so tests never reach the network.
 *
 * Every request carries the `apiKey` header plus `timestamp` (13-digit ms, UTC) and
 * `sign = MD5(apiKey + timestamp + apiSecret)` as query parameters. EPROLO accepts a timestamp within one day.
 * Responses are `{ code, msg, data }`; code "0" (string or number) is success, anything else is an EproloApiError.
 */
export const EPROLO_BASE_URL = 'https://openapi.eprolo.com';

/** EPROLO's published sandbox credentials. */
export const EPROLO_SANDBOX_KEY = 'TEST_8888888_Key';
export const EPROLO_SANDBOX_SECRET = 'TEST_8888888_Secret';

/** Webhook types for add_shop_webhook / delete_shop_webhook. */
export const EPROLO_WEBHOOK_ORDER_SHIPPED = 0;
export const EPROLO_WEBHOOK_QUOTATION = 1;

const TIMEOUT_MS = 15_000;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface EproloCredentials {
  apiKey: string;
  apiSecret: string;
}

export interface EproloClientOptions extends EproloCredentials {
  fetch?: FetchLike;
  baseUrl?: string;
  /** Milliseconds since the epoch. */
  now?: () => number;
}

export class EproloApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'EproloApiError';
    this.code = code;
  }
}

export interface EproloCategory {
  id: number;
  sort?: number;
  name: string;
  pic?: string;
}

export interface EproloSubCategory {
  id: number;
  sort?: number;
  name: string;
  pic?: string;
  waretypeid: number;
  typename?: string;
}

export interface EproloShippingCost {
  logistics_id: number;
  country: string;
  countryCN?: string;
  countrycode: string;
  ship_method: string;
  cost: number;
  shiptime: string;
  updatetime?: string;
}

export interface EproloLogisticsCost {
  variantids: string[];
  cost_list: EproloShippingCost[];
}

export interface EproloVariant {
  id: string;
  title: string | null;
  sku: string | null;
  productid: string;
  imagesid: string | null;
  option1: string | null;
  option2: string | null;
  option3: string | null;
  cost: number | string;
  weight: number | null;
  inventory_quantity: number | null;
  position: number | null;
  logistics_cost_list?: EproloLogisticsCost[];
}

export interface EproloImage {
  id: string;
  productid: string;
  src: string;
  position: number | null;
}

export interface EproloOption {
  id: string;
  name: string;
  productid: string;
  position: number | null;
}

export interface EproloProduct {
  id: string;
  title: string;
  handle?: string | null;
  status: number;
  body_html: string | null;
  imagefirst: string | null;
  createtime?: string;
  updatetime?: string;
  wareTypeId?: string | null;
  wareTypeTwoId?: string | null;
  sensitive_type?: string | null;
  isship?: number;
  variantlist: EproloVariant[];
  imagelist: EproloImage[];
  optionlist: EproloOption[];
  logistics_cost_list?: EproloLogisticsCost[];
}

export interface EproloProductListQuery {
  /** Zero-based: EPROLO's first page is 0 (its default). */
  page_index?: number;
  /** Default 20, at most 200. */
  page_size?: number;
  /** A top-level category id from product_type.html. */
  wareTypeId?: string;
  begin_time?: string;
  end_time?: string;
  begin_update_time?: string;
  end_update_time?: string;
  /** 1 = imported (default), 3 = in the import list. */
  status?: 1 | 3;
}

export interface EproloOrderItemInput {
  variantsid: string;
  quantity: number;
}

/** The New Order (add_order.html) request body. */
export interface EproloNewOrder {
  order_id: string;
  order_number: string;
  tax_cost: number;
  note?: string;
  email?: string;
  shipping_name: string;
  shipping_last_name?: string;
  shipping_phone?: string;
  shipping_company?: string;
  shipping_country: string;
  shipping_country_code: string;
  shipping_province: string;
  shipping_province_code: string;
  shipping_city: string;
  shipping_address: string;
  shipping_address2?: string;
  shipping_post_code: string;
  shipping_taxNumber?: string;
  logistics_id?: number;
  shop_open_id?: number;
  orderItemlist: EproloOrderItemInput[];
}

export interface EproloOrder {
  order_id: string;
  order_no?: string | null;
  /** EPROLO's own order code, e.g. "9200522171302265680932964". */
  orderid?: string | null;
  status?: number | null;
  [key: string]: unknown;
}

export interface EproloWebhook {
  type: number | string;
  url: string;
  sign_key?: string;
}

type Query = Record<string, string | number | undefined | null>;

export class EproloClient {
  private readonly apiKey: string;
  private readonly apiSecret: string;
  private readonly fetchFn: FetchLike;
  private readonly baseUrl: string;
  private readonly now: () => number;

  constructor(options: EproloClientOptions) {
    if (!options.apiKey || !options.apiSecret) throw new Error('EPROLO API key and secret are required.');
    this.apiKey = options.apiKey;
    this.apiSecret = options.apiSecret;
    this.fetchFn = options.fetch ?? ((input, init) => fetch(input, init));
    this.baseUrl = (options.baseUrl ?? EPROLO_BASE_URL).replace(/\/+$/, '');
    this.now = options.now ?? Date.now;
  }

  /** The signed URL for `path` (e.g. 'product_type.html') with `query`. Exposed for tests. */
  signedUrl(path: string, query: Query = {}): string {
    const timestamp = String(Math.floor(this.now()));
    const params = new URLSearchParams();
    params.set('sign', eproloSign(this.apiKey, timestamp, this.apiSecret));
    params.set('timestamp', timestamp);
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') params.set(k, String(v));
    }
    return `${this.baseUrl}/${path.replace(/^\/+/, '')}?${params.toString()}`;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, query: Query = {}, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(this.signedUrl(path, query), {
        method,
        headers: { apiKey: this.apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason = (err as Error)?.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
      throw new EproloApiError('network', `EPROLO ${reason}.`);
    }
    const text = await res.text();
    let parsed: { code?: unknown; msg?: unknown; data?: unknown } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg = parsed && typeof parsed.msg === 'string' && parsed.msg ? parsed.msg : `HTTP ${res.status}`;
      throw new EproloApiError(String(parsed?.code ?? res.status), `EPROLO error: ${msg}`);
    }
    if (!parsed || typeof parsed !== 'object') throw new EproloApiError('parse', 'EPROLO returned an unreadable response.');
    const code = String(parsed.code ?? '');
    if (code !== '0') {
      const msg = typeof parsed.msg === 'string' && parsed.msg ? parsed.msg : 'request failed';
      throw new EproloApiError(code || '-1', `EPROLO error ${code || '-1'}: ${msg}`);
    }
    return parsed.data as T;
  }

  /** A cheap authenticated call (the category list). Resolves when the credentials work, throws otherwise. */
  async testConnection(): Promise<{ ok: true; categories: number }> {
    const data = await this.listCategories();
    return { ok: true, categories: data.list.length };
  }

  /** product_type.html: top-level categories (or one, by id). */
  async listCategories(id?: string): Promise<{ root_path: string | null; list: EproloCategory[] }> {
    const data = await this.request<{ root_path?: string; list?: EproloCategory[] } | null>('GET', 'product_type.html', { id });
    return { root_path: data?.root_path ?? null, list: Array.isArray(data?.list) ? data!.list : [] };
  }

  /** product_type_two.html: second-level categories, optionally under one parent. */
  async listSubCategories(typeid?: string): Promise<EproloSubCategory[]> {
    const data = await this.request<EproloSubCategory[] | null>('GET', 'product_type_two.html', { typeid });
    return Array.isArray(data) ? data : [];
  }

  /** product_list.html: products already added to this EPROLO account. `page_index` is zero-based. */
  async searchProducts(query: EproloProductListQuery = {}): Promise<EproloProduct[]> {
    const data = await this.request<EproloProduct[] | null>('GET', 'product_list.html', { ...query });
    return Array.isArray(data) ? data.map(normalizeProduct) : [];
  }

  /**
   * add_product.html (POST {"ids": [...]}): copy catalogue products (eprolo_product_list.html ids) into this EPROLO
   * account. EPROLO answers with the account's copies, which carry their OWN product and variant ids; those are the
   * ids getproduct.html, product_list.html and New Order accept.
   */
  async addProducts(ids: string[]): Promise<EproloProduct[]> {
    const clean = ids.map((id) => String(id).trim()).filter(Boolean);
    if (clean.length === 0) return [];
    const data = await this.request<EproloProduct[] | EproloProduct | null>('POST', 'add_product.html', {}, { ids: clean });
    const list = Array.isArray(data) ? data : data && typeof data === 'object' ? [data] : [];
    return list.filter((p) => p && typeof p === 'object').map(normalizeProduct);
  }

  /**
   * getproduct.html: one product with its variants (the only source of the `variantsid` New Order needs) and its
   * shipping costs. `id` must be a product in this EPROLO account (product_list.html, or what addProducts returned):
   * a catalogue id that was never added answers code -1 "No data" (see isEproloNoData). `storeProductId` is EPROLO's
   * required "your store product_id"; it defaults to the EPROLO id.
   */
  async getProductDetail(id: string, storeProductId?: string): Promise<EproloProduct | null> {
    const data = await this.request<EproloProduct[] | EproloProduct | null>('GET', 'getproduct.html', {
      id,
      product_id: storeProductId ?? id,
    });
    const first = Array.isArray(data) ? data[0] : data;
    return first && typeof first === 'object' ? normalizeProduct(first) : null;
  }

  /**
   * eprolo_product_list.html: the whole EPROLO catalogue, one page at a time (page starts at 1). Its ids are catalogue
   * ids: pass them to addProducts before getProductDetail, which only knows this account's products.
   */
  async getAllProducts(page = 1): Promise<EproloProduct[]> {
    const data = await this.request<EproloProduct[] | null>('GET', 'eprolo_product_list.html', { page });
    return Array.isArray(data) ? data.map(normalizeProduct) : [];
  }

  /** get_product_shiping_fees.html: per-variant shipping costs, optionally for one country (ISO-2). */
  async getShippingRates(input: { productId: string; variantId: string; countryCode?: string }): Promise<EproloVariant[]> {
    const data = await this.request<{ variantlist?: EproloVariant[] } | null>('GET', 'get_product_shiping_fees.html', {
      productid: input.productId,
      variantId: input.variantId,
      countrycode: input.countryCode?.toUpperCase(),
    });
    return Array.isArray(data?.variantlist) ? data!.variantlist : [];
  }

  /** add_order.html (POST): New Order. */
  async createOrder(order: EproloNewOrder): Promise<EproloOrder> {
    const data = await this.request<EproloOrder | null>('POST', 'add_order.html', {}, order);
    return data ?? { order_id: order.order_id };
  }

  /** shop_webhook_list.html: the webhooks registered on this account. */
  async getWebhookUrl(): Promise<EproloWebhook[]> {
    const data = await this.request<{ list?: EproloWebhook[] } | null>('GET', 'shop_webhook_list.html');
    return Array.isArray(data?.list) ? data!.list : [];
  }

  /** add_shop_webhook.html (POST): register `url`. EPROLO signs each push as MD5(body + signKey). */
  async setWebhookUrl(input: { url: string; signKey: string; type?: number }): Promise<void> {
    await this.request<null>('POST', 'add_shop_webhook.html', {}, {
      url: input.url,
      sign_key: input.signKey,
      type: input.type ?? EPROLO_WEBHOOK_ORDER_SHIPPED,
    });
  }

  /** delete_shop_webhook.html (POST). */
  async deleteWebhook(type: number = EPROLO_WEBHOOK_ORDER_SHIPPED): Promise<void> {
    await this.request<null>('POST', 'delete_shop_webhook.html', {}, { type });
  }
}

/** EPROLO's answer for a lookup that matched nothing in this account: `{"code":"-1","msg":"No data"}`. */
export function isEproloNoData(err: unknown): boolean {
  return err instanceof EproloApiError && err.code === '-1' && /no data/i.test(err.message);
}

/** sign = MD5(apiKey + timestamp + apiSecret). */
export function eproloSign(apiKey: string, timestamp: string, apiSecret: string): string {
  return md5(`${apiKey}${timestamp}${apiSecret}`);
}

function normalizeProduct(p: EproloProduct): EproloProduct {
  return {
    ...p,
    id: String(p.id),
    variantlist: Array.isArray(p.variantlist) ? p.variantlist.map((v) => ({ ...v, id: String(v.id) })) : [],
    imagelist: Array.isArray(p.imagelist) ? p.imagelist : [],
    optionlist: Array.isArray(p.optionlist) ? p.optionlist : [],
  };
}

/** A variant's cost in minor units (EPROLO reports USD as a decimal number or string). */
export function variantCostCents(v: Pick<EproloVariant, 'cost'>): number {
  const n = typeof v.cost === 'number' ? v.cost : Number.parseFloat(String(v.cost ?? ''));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
}

/** "Black / L" from a variant's options, falling back to its title, then its SKU. */
export function variantLabel(v: Pick<EproloVariant, 'option1' | 'option2' | 'option3' | 'title' | 'sku' | 'id'>): string {
  const opts = [v.option1, v.option2, v.option3].filter((o): o is string => !!o && o !== 'null');
  return opts.length ? opts.join(' / ') : v.title || v.sku || v.id;
}

/** Images sorted by EPROLO's position, deduplicated, protocol-relative URLs made https. */
export function productImageUrls(p: Pick<EproloProduct, 'imagelist' | 'imagefirst'>): string[] {
  const urls = [...p.imagelist]
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((img) => img.src);
  if (p.imagefirst) urls.unshift(p.imagefirst);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    if (!raw) continue;
    const url = raw.startsWith('//') ? `https:${raw}` : raw.replace(/^http:\/\//i, 'https://');
    if (!seen.has(url)) {
      seen.add(url);
      out.push(url);
    }
  }
  return out;
}
