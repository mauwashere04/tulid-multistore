import type { TenantDb } from '../tenant/tenantDb';
import { currentTenant } from '../tenant/context';
import { hooksUrl } from '../tenant/storeUrl';
import { currencyDecimals, toMajorUnits, toMinorUnits } from '../../money';
import { createPendingPayment, getPendingByHash, pendingToPaidOrder } from './lightning/pending';
import type {
  CreateCheckoutParams,
  PaymentProvider,
  WebhookResult,
} from './provider';
import type { PaidOrderInput } from '../orders/db';

export const PAYPAL_SANDBOX_BASE = 'https://api-m.sandbox.paypal.com';
export const PAYPAL_LIVE_BASE = 'https://api-m.paypal.com';

export type PayPalEnv = 'sandbox' | 'live';

export function payPalBaseUrl(env: PayPalEnv): string {
  return env === 'live' ? PAYPAL_LIVE_BASE : PAYPAL_SANDBOX_BASE;
}

export interface PayPalConfig {
  clientId: string;
  secret: string;
  env?: PayPalEnv;
  storeName?: string;
  returnUrl?: string;
  fetch?: typeof fetch;
}

export interface PayPalCaptureResult {
  status: string;
  orderId: string;
  captureId: string | null;
  amountCents: number | null;
  currency: string | null;
}

const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();

export function clearPayPalTokenCache(): void {
  tokenCache.clear();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function paypalEnv(config: PayPalConfig): PayPalEnv {
  return config.env === 'live' ? 'live' : 'sandbox';
}

function paypalFetch(config: PayPalConfig): typeof fetch {
  return config.fetch ?? globalThis.fetch;
}

function formatPayPalAmount(cents: number, currency: string): string {
  return toMajorUnits(cents, currency).toFixed(currencyDecimals(currency));
}

function clip(value: string | null | undefined, max: number): string {
  return (value ?? '').slice(0, max);
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    const data: unknown = JSON.parse(text);
    return data;
  } catch {
    throw new Error('PayPal returned invalid JSON.');
  }
}

async function getAccessToken(config: PayPalConfig): Promise<string> {
  const base = payPalBaseUrl(paypalEnv(config));
  const key = `${base}\0${config.clientId}\0${config.secret}`;
  const cached = tokenCache.get(key);
  if (cached && Date.now() < cached.expiresAtMs) return cached.token;

  const res = await paypalFetch(config)(`${base}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${config.clientId}:${config.secret}`)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`PayPal auth failed: ${res.status}`);
  const data = await readJson(res);
  if (!isRecord(data) || typeof data.access_token !== 'string' || data.access_token.length === 0) {
    throw new Error('PayPal auth failed: missing access token.');
  }
  const expiresIn = typeof data.expires_in === 'number' ? data.expires_in : 0;
  if (expiresIn > 60) {
    tokenCache.set(key, {
      token: data.access_token,
      expiresAtMs: Date.now() + Math.max(0, expiresIn - 60) * 1000,
    });
  }
  return data.access_token;
}

function approvalHref(links: unknown): string | null {
  if (!Array.isArray(links)) return null;
  let approve: string | null = null;
  for (const link of links) {
    if (!isRecord(link) || typeof link.href !== 'string' || typeof link.rel !== 'string') continue;
    if (link.rel === 'payer-action') return link.href;
    if (link.rel === 'approve') approve = link.href;
  }
  return approve;
}

function isOrderAlreadyCaptured(body: unknown): boolean {
  if (!isRecord(body) || !Array.isArray(body.details)) return false;
  return body.details.some((item) => isRecord(item) && item.issue === 'ORDER_ALREADY_CAPTURED');
}

interface CaptureFields {
  status: string | null;
  id: string | null;
  value: string | null;
  currencyCode: string | null;
}

function readOrderCapture(data: unknown): { orderStatus: string | null; capture: CaptureFields | null } {
  if (!isRecord(data)) return { orderStatus: null, capture: null };
  const orderStatus = typeof data.status === 'string' ? data.status : null;
  const units = Array.isArray(data.purchase_units) ? data.purchase_units : [];
  const unit = units[0];
  if (!isRecord(unit) || !isRecord(unit.payments) || !Array.isArray(unit.payments.captures)) {
    return { orderStatus, capture: null };
  }
  const cap = unit.payments.captures[0];
  if (!isRecord(cap)) return { orderStatus, capture: null };
  const amount = isRecord(cap.amount) ? cap.amount : null;
  return {
    orderStatus,
    capture: {
      status: typeof cap.status === 'string' ? cap.status : null,
      id: typeof cap.id === 'string' ? cap.id : null,
      value: amount && typeof amount.value === 'string' ? amount.value : null,
      currencyCode: amount && typeof amount.currency_code === 'string' ? amount.currency_code : null,
    },
  };
}

function toCaptureResult(orderId: string, data: unknown): PayPalCaptureResult {
  const parsed = readOrderCapture(data);
  const capture = parsed.capture;
  const amountCents =
    capture?.value && capture.currencyCode
      ? toMinorUnits(Number(capture.value), capture.currencyCode)
      : null;
  return {
    status: capture?.status || parsed.orderStatus || 'UNKNOWN',
    orderId,
    captureId: capture?.id ?? null,
    amountCents,
    currency: capture?.currencyCode ? capture.currencyCode.toLowerCase() : null,
  };
}

export function createPayPalProvider(db: TenantDb, config: PayPalConfig): PaymentProvider {
  return {
    async createCheckout(params: CreateCheckoutParams): Promise<{ url: string }> {
      const currency = (params.lineItems[0]?.currency ?? 'usd').toUpperCase();
      const fmt = (cents: number) => formatPayPalAmount(cents, currency);
      const itemTotalCents = params.lineItems.reduce((sum, line) => sum + line.amountCents * line.quantity, 0);
      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const discountCents = 0;
      const taxCents = 0;
      const totalCents = itemTotalCents + shippingCents - discountCents + taxCents;
      const publicId = params.metadata?.public_id ?? crypto.randomUUID();
      const returnUrl = config.returnUrl ?? `${hooksUrl(currentTenant(), 'paypal')}/return`;
      const shippingPreference =
        params.selectedShipping && params.selectedShipping.deliveryMethod !== 'pickup'
          ? 'SET_PROVIDED_ADDRESS'
          : 'NO_SHIPPING';
      const ship = params.selectedShipping;
      const shipping =
        shippingPreference === 'SET_PROVIDED_ADDRESS' && ship
          ? {
              shipping: {
                name: { full_name: clip(ship.address.name, 300) },
                address: {
                  address_line_1: clip(ship.address.line1, 300),
                  ...(ship.address.line2 ? { address_line_2: clip(ship.address.line2, 300) } : {}),
                  admin_area_2: clip(ship.address.city, 120),
                  ...(ship.address.state ? { admin_area_1: clip(ship.address.state, 300) } : {}),
                  postal_code: clip(ship.address.postal, 60),
                  country_code: (ship.address.country ?? '').toUpperCase(),
                },
              },
            }
          : {};

      const token = await getAccessToken(config);
      const base = payPalBaseUrl(paypalEnv(config));
      const res = await paypalFetch(config)(`${base}/v2/checkout/orders`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'PayPal-Request-Id': `create-${publicId}`,
        },
        body: JSON.stringify({
          intent: 'CAPTURE',
          purchase_units: [
            {
              reference_id: publicId,
              custom_id: publicId,
              amount: {
                currency_code: currency,
                value: fmt(totalCents),
                breakdown: {
                  item_total: { currency_code: currency, value: fmt(itemTotalCents) },
                  shipping: { currency_code: currency, value: fmt(shippingCents) },
                  discount: { currency_code: currency, value: fmt(discountCents) },
                  tax_total: { currency_code: currency, value: fmt(taxCents) },
                },
              },
              items: params.lineItems.map((line) => ({
                name: line.name.slice(0, 127),
                unit_amount: { currency_code: currency, value: fmt(line.amountCents) },
                quantity: String(line.quantity),
                ...(line.sku ? { sku: line.sku.slice(0, 127) } : {}),
              })),
              ...shipping,
            },
          ],
          payment_source: {
            paypal: {
              experience_context: {
                brand_name: (config.storeName || 'Store').slice(0, 127),
                shipping_preference: shippingPreference,
                user_action: 'PAY_NOW',
                landing_page: 'NO_PREFERENCE',
                return_url: returnUrl,
                cancel_url: params.cancelUrl,
              },
            },
          },
        }),
      });
      const data = await readJson(res);
      if (!res.ok) throw new Error(`PayPal order create failed: ${res.status}`);
      const orderId = isRecord(data) && typeof data.id === 'string' ? data.id : null;
      const href = isRecord(data) ? approvalHref(data.links) : null;
      if (!orderId || !href) throw new Error('PayPal order create failed: missing order id or approval link.');

      await createPendingPayment(db, {
        publicId,
        paymentHash: orderId,
        backend: 'paypal',
        bolt11: null,
        amountSat: null,
        amountTotalCents: totalCents,
        currency: currency.toLowerCase(),
        email: params.selectedShipping?.email ?? null,
        itemsJson: params.orderItemsJson ?? null,
        shippingCents,
        shippingLabel: params.selectedShipping?.label ?? null,
        shippingWeightGrams: params.selectedShipping?.weightGrams ?? null,
        deliveryMethod: params.selectedShipping?.deliveryMethod ?? null,
        shipAddressJson: params.selectedShipping ? JSON.stringify(params.selectedShipping.address) : null,
        reservationId: params.metadata?.reservation_id ?? null,
        expiresAt: null,
      });

      return { url: href };
    },

    async verifyWebhook(_payload: string, _headers: Headers): Promise<WebhookResult> {
      throw new Error('PayPal webhook verification is implemented in P2.');
    },
  };
}

export async function capturePayPalOrder(config: PayPalConfig, orderId: string): Promise<PayPalCaptureResult> {
  const token = await getAccessToken(config);
  const base = payPalBaseUrl(paypalEnv(config));
  const fetchImpl = paypalFetch(config);
  const encoded = encodeURIComponent(orderId);
  let res = await fetchImpl(`${base}/v2/checkout/orders/${encoded}/capture`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'PayPal-Request-Id': `capture-${orderId}`,
    },
    body: '{}',
  });
  if (res.status === 422) {
    const problem = await readJson(res);
    if (isOrderAlreadyCaptured(problem)) {
      res = await fetchImpl(`${base}/v2/checkout/orders/${encoded}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  }
  if (!res.ok) throw new Error(`PayPal capture failed: ${res.status}`);
  const data = await readJson(res);
  return toCaptureResult(orderId, data);
}

export async function settlePayPalReturn(
  db: TenantDb,
  input: {
    token: string;
    config: PayPalConfig;
    origin: string;
    recordOrder: (result: WebhookResult) => Promise<void>;
    guestToken: (publicId: string) => Promise<string | null>;
  },
): Promise<
  | { status: 303; location: string }
  | { status: 400 | 404 | 409 | 502; publicId?: string; message: string }
> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.token)) {
    return { status: 400, message: 'Missing or invalid PayPal token.' };
  }
  const pending = await getPendingByHash(db, input.token);
  if (!pending || pending.backend !== 'paypal') {
    return { status: 404, message: 'Pending checkout not found.' };
  }

  let capture: PayPalCaptureResult;
  try {
    capture = await capturePayPalOrder(input.config, input.token);
  } catch {
    return {
      status: 502,
      publicId: pending.public_id,
      message: 'Could not confirm PayPal payment. Please contact us with your reference.',
    };
  }

  const confirmed =
    capture.status === 'COMPLETED' &&
    capture.captureId !== null &&
    capture.currency === pending.currency.toLowerCase() &&
    capture.amountCents === pending.amount_total_cents;
  if (!confirmed || capture.captureId === null) {
    return {
      status: 409,
      publicId: pending.public_id,
      message: `Payment confirmation mismatch. Please contact us with reference ${pending.public_id}.`,
    };
  }

  const paidOrder: PaidOrderInput = {
    ...pendingToPaidOrder(pending),
    paymentMethod: 'paypal',
    providerPaymentId: capture.captureId,
  };
  await input.recordOrder({
    type: 'paypal.captured',
    settlePendingPaymentId: input.token,
    order: paidOrder,
  });
  const guest = await input.guestToken(pending.public_id);
  return { status: 303, location: guest ? `${input.origin}/order/${guest}` : `${input.origin}/` };
}
