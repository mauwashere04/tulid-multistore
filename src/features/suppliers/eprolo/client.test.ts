import { describe, expect, it, vi, type Mock } from 'vitest';
import { md5 } from './md5';
import {
  EPROLO_SANDBOX_KEY,
  EPROLO_SANDBOX_SECRET,
  EproloApiError,
  EproloClient,
  eproloSign,
  isEproloNoData,
  productImageUrls,
  variantCostCents,
  variantLabel,
  type EproloNewOrder,
} from './client';

const NOW = 1_767_000_000_123;

function ok(data: unknown): Response {
  return new Response(JSON.stringify({ code: '0', msg: 'success', data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function setup(responses: Response[]) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const res of responses) fetchMock.mockResolvedValueOnce(res);
  const client = new EproloClient({
    apiKey: EPROLO_SANDBOX_KEY,
    apiSecret: EPROLO_SANDBOX_SECRET,
    fetch: (input, init) => fetchMock(input, init),
    now: () => NOW,
  });
  return { client, fetchMock };
}

function call(fetchMock: Mock<typeof fetch>, n = 0) {
  const [input, init] = fetchMock.mock.calls[n] ?? [];
  return { url: new URL(String(input)), init };
}

describe('EPROLO signing', () => {
  it('signs as MD5(apiKey + timestamp + apiSecret)', () => {
    expect(eproloSign('k', '1700000000000', 's')).toBe(md5('k1700000000000s'));
  });

  it('sends the apiKey header, a 13-digit timestamp and the sign on every request', async () => {
    const { client, fetchMock } = setup([ok({ list: [{ id: 1, name: 'Fitness' }] })]);
    await client.listCategories();
    const { url, init } = call(fetchMock);
    expect(url.origin + url.pathname).toBe('https://openapi.eprolo.com/product_type.html');
    const ts = url.searchParams.get('timestamp');
    expect(ts).toBe(String(NOW));
    expect(ts).toMatch(/^\d{13}$/);
    expect(url.searchParams.get('sign')).toBe(md5(`${EPROLO_SANDBOX_KEY}${NOW}${EPROLO_SANDBOX_SECRET}`));
    expect(new Headers(init?.headers).get('apiKey')).toBe(EPROLO_SANDBOX_KEY);
    expect(init?.method).toBe('GET');
  });

  it('refuses to build without credentials', () => {
    expect(() => new EproloClient({ apiKey: '', apiSecret: 'x' })).toThrow(/required/);
  });
});

describe('EPROLO client methods', () => {
  it('testConnection counts the categories', async () => {
    const { client } = setup([ok({ root_path: null, list: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] })]);
    await expect(client.testConnection()).resolves.toEqual({ ok: true, categories: 2 });
  });

  it('getProductDetail takes the first product and normalises ids to strings', async () => {
    const { client, fetchMock } = setup([
      ok([{ id: 77, title: 'Belt', status: 1, body_html: null, imagefirst: null, variantlist: [{ id: 9, cost: '4.5' }], imagelist: [], optionlist: [] }]),
    ]);
    const product = await client.getProductDetail('77');
    expect(product?.id).toBe('77');
    expect(product?.variantlist[0]?.id).toBe('9');
    const { url } = call(fetchMock);
    expect(url.pathname).toBe('/getproduct.html');
    expect(url.searchParams.get('id')).toBe('77');
    expect(url.searchParams.get('product_id')).toBe('77');
  });

  it('getProductDetail sends GET getproduct.html with the documented id + product_id query and reads the array', async () => {
    // The Get Product Detail return example, trimmed: `data` is an array of one product.
    const { client, fetchMock } = setup([
      ok([
        {
          id: '7445462',
          title: 'LiitoKala Lii-ND4 NiMH / Cd charger',
          status: 1,
          body_html: '<p>Charger</p>',
          imagefirst: 'http://ae01.alicdn.com/kf/a.jpg',
          wareTypeId: ',24,19,',
          variantlist: [{ id: '139661180', productid: '7445462', sku: 'FDFE90E2', cost: 3.1, option1: 'lii-ND4 and adapter', option2: 'EU', option3: null }],
          imagelist: [{ id: '49604887', productid: '7445462', src: 'http://ae01.alicdn.com/kf/b.jpg', position: 1 }],
          optionlist: [{ id: '14671548', productid: '7445462', name: 'Socket Standard', position: null }],
          logistics_cost_list: [{ variantids: ['139661180'], cost_list: [{ logistics_id: 212, countrycode: 'GB', cost: 6.71, shiptime: '10-20 days', ship_method: '', country: 'UNITEDKINGDOM' }] }],
        },
      ]),
    ]);
    const product = await client.getProductDetail('7445462');
    const { url, init } = call(fetchMock);
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(url.origin + url.pathname).toBe('https://openapi.eprolo.com/getproduct.html');
    expect([...url.searchParams.keys()].sort()).toEqual(['id', 'product_id', 'sign', 'timestamp']);
    expect(product?.variantlist[0]).toMatchObject({ id: '139661180', sku: 'FDFE90E2' });
    expect(product?.logistics_cost_list?.[0]?.cost_list[0]?.countrycode).toBe('GB');
  });

  it('getProductDetail on an id outside this account surfaces EPROLO "-1: No data" as isEproloNoData', async () => {
    const { client } = setup([new Response(JSON.stringify({ code: '-1', msg: 'No data', data: null }), { status: 200 })]);
    const err = await client.getProductDetail('10086926').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EproloApiError);
    expect((err as Error).message).toBe('EPROLO error -1: No data');
    expect(isEproloNoData(err)).toBe(true);
    expect(isEproloNoData(new EproloApiError('-1', 'EPROLO error -1: apiKey cannot be null'))).toBe(false);
    expect(isEproloNoData(new Error('No data'))).toBe(false);
  });

  it('addProducts POSTs {"ids": [...]} to add_product.html and returns the account copies with their own ids', async () => {
    // The Import Products return example: catalogue id 9971562 comes back as account product 10667766.
    const { client, fetchMock } = setup([
      ok([
        {
          id: '10667766',
          title: 'Custom Zippered Pillow Case 18"x18" (one side)',
          status: 1,
          body_html: null,
          imagefirst: null,
          variantlist: [{ id: 33215824585, productid: '10667766', sku: '3642EE34', cost: 4.26 }],
          imagelist: [],
          optionlist: [],
          product_id: null,
        },
      ]),
    ]);
    const added = await client.addProducts([' 9971562 ', '']);
    const { url, init } = call(fetchMock);
    expect(url.pathname).toBe('/add_product.html');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ ids: ['9971562'] });
    expect(url.searchParams.get('sign')).toBe(md5(`${EPROLO_SANDBOX_KEY}${NOW}${EPROLO_SANDBOX_SECRET}`));
    expect(added.map((p) => p.id)).toEqual(['10667766']);
    expect(added[0]?.variantlist[0]?.id).toBe('33215824585');
  });

  it('addProducts sends nothing for an empty list', async () => {
    const { client, fetchMock } = setup([]);
    await expect(client.addProducts([])).resolves.toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('searchProducts and getAllProducts hit the documented list endpoints', async () => {
    const { client, fetchMock } = setup([ok([]), ok([])]);
    await client.searchProducts({ page_index: 2, page_size: 20 });
    await client.getAllProducts(3);
    expect(call(fetchMock, 0).url.pathname).toBe('/product_list.html');
    expect(call(fetchMock, 0).url.searchParams.get('page_index')).toBe('2');
    expect(call(fetchMock, 1).url.pathname).toBe('/eprolo_product_list.html');
    expect(call(fetchMock, 1).url.searchParams.get('page')).toBe('3');
  });

  it('getShippingRates sends the product, variant and upper-cased country', async () => {
    const { client, fetchMock } = setup([ok({ variantlist: [] })]);
    await client.getShippingRates({ productId: '1', variantId: '2', countryCode: 'us' });
    const { url } = call(fetchMock);
    expect(url.pathname).toBe('/get_product_shiping_fees.html');
    expect(url.searchParams.get('countrycode')).toBe('US');
  });

  it('createOrder POSTs the order as JSON', async () => {
    const { client, fetchMock } = setup([ok({ order_id: 'ord_1', orderid: '9200' })]);
    const order: EproloNewOrder = {
      order_id: 'ord_1',
      order_number: '1001',
      tax_cost: 0,
      shipping_name: 'Alex',
      shipping_country: 'United States',
      shipping_country_code: 'US',
      shipping_province: 'FL',
      shipping_province_code: 'FL',
      shipping_city: 'Miami',
      shipping_address: '100 Main St',
      shipping_post_code: '33101',
      orderItemlist: [{ variantsid: '9', quantity: 2 }],
    };
    await expect(client.createOrder(order)).resolves.toMatchObject({ orderid: '9200' });
    const { url, init } = call(fetchMock);
    expect(url.pathname).toBe('/add_order.html');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(order);
  });

  it('webhook methods use add / list / delete_shop_webhook', async () => {
    const { client, fetchMock } = setup([ok(null), ok({ list: [{ type: 0, url: 'https://s.example/hooks/eprolo' }] }), ok(null)]);
    await client.setWebhookUrl({ url: 'https://s.example/hooks/eprolo', signKey: 'abc', type: 0 });
    const hooks = await client.getWebhookUrl();
    await client.deleteWebhook(0);
    expect(call(fetchMock, 0).url.pathname).toBe('/add_shop_webhook.html');
    expect(JSON.parse(String(call(fetchMock, 0).init?.body))).toEqual({ url: 'https://s.example/hooks/eprolo', sign_key: 'abc', type: 0 });
    expect(hooks).toHaveLength(1);
    expect(call(fetchMock, 1).url.pathname).toBe('/shop_webhook_list.html');
    expect(call(fetchMock, 2).url.pathname).toBe('/delete_shop_webhook.html');
    expect(JSON.parse(String(call(fetchMock, 2).init?.body))).toEqual({ type: 0 });
  });

  it('throws EproloApiError with the code and message for a non-zero code', async () => {
    const { client } = setup([new Response(JSON.stringify({ code: '1003', msg: 'sign error', data: null }), { status: 200 })]);
    const err = await client.listCategories().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EproloApiError);
    expect((err as EproloApiError).code).toBe('1003');
    expect((err as EproloApiError).message).toContain('sign error');
  });

  it('turns a network failure into a readable EproloApiError', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'));
    const client = new EproloClient({ apiKey: 'k', apiSecret: 's', fetch: (i, init) => fetchMock(i, init) });
    await expect(client.listCategories()).rejects.toThrow('EPROLO could not be reached.');
  });
});

describe('EPROLO helpers', () => {
  it('variantCostCents reads numbers and decimal strings', () => {
    expect(variantCostCents({ cost: 12.34 })).toBe(1234);
    expect(variantCostCents({ cost: '4.5' })).toBe(450);
    expect(variantCostCents({ cost: 'n/a' })).toBe(0);
  });

  it('variantLabel joins options and falls back to title, SKU, id', () => {
    const base = { option1: null, option2: null, option3: null, title: null, sku: null, id: '9' };
    expect(variantLabel({ ...base, option1: 'Black', option2: 'L' })).toBe('Black / L');
    expect(variantLabel({ ...base, title: 'Default' })).toBe('Default');
    expect(variantLabel(base)).toBe('9');
  });

  it('productImageUrls forces https and removes duplicates', () => {
    expect(
      productImageUrls({
        imagefirst: '//cdn.example/a.jpg',
        imagelist: [
          { id: '1', productid: '1', src: 'http://cdn.example/b.jpg', position: 2 },
          { id: '2', productid: '1', src: '//cdn.example/a.jpg', position: 1 },
        ],
      }),
    ).toEqual(['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg']);
  });
});
