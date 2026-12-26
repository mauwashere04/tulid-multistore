import type { TenantDb } from '../tenant/tenantDb';
import { currentTenant } from '../tenant/context';
import { hooksUrl } from '../tenant/storeUrl';
import { currencyDecimals, toMajorUnits, toMinorUnits } from '../../money';
import { stampDiscountCents } from '../discounts/codes';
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
  /** PayPal webhook id from the vault. Required to verify webhooks, not to start checkout. */
  webhookId?: string;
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

/**
 * PayPal refused to create the order. Carries PayPal's own error name and `details[].issue` codes (plus the fields they
 * point at) so checkout can tell a bad shipping address apart from a provider outage. Never carries card or token data.
 */
export class PayPalCheckoutError extends Error {
  readonly status: number;
  readonly issues: string[];
  readonly fields: string[];

  constructor(status: number, issues: string[], fields: string[]) {
    super(`PayPal order create failed: ${status}${issues.length ? ` (${issues.join(', ')})` : ''}`);
    this.name = 'PayPalCheckoutError';
    this.status = status;
    this.issues = issues;
    this.fields = fields;
  }
}

const ADDRESS_ISSUES = new Set([
  'SHIPPING_ADDRESS_INVALID',
  'INVALID_SHIPPING_ADDRESS',
  'ADDRESS_ERROR',
  'COUNTRY_NOT_SUPPORTED',
]);
const ADDRESS_FIELD = /shipping\/address|postal_code|admin_area_1|country_code/i;

/** True when PayPal rejected the order because of the shipping address or country (not an outage). */
export function isPayPalAddressProblem(error: unknown): boolean {
  if (!(error instanceof PayPalCheckoutError)) return false;
  return error.issues.some((issue) => ADDRESS_ISSUES.has(issue)) || error.fields.some((field) => ADDRESS_FIELD.test(field));
}

export const PAYPAL_ADDRESS_TITLE = 'Check your shipping address';

/** The shopper-facing text for an address/country rejection. `supportEmail` is the store's own support address, if any. */
export function payPalAddressMessage(supportEmail: string | null): string {
  return (
    "PayPal couldn't accept this shipping address. Please check the street, city, state, ZIP code and country, then try again. " +
    (supportEmail ? `If it still fails, email ${supportEmail}.` : 'If it still fails, contact us.')
  );
}

function payPalErrorFromBody(status: number, data: unknown): PayPalCheckoutError {
  const issues: string[] = [];
  const fields: string[] = [];
  if (isRecord(data)) {
    if (typeof data.name === 'string') issues.push(data.name);
    if (Array.isArray(data.details)) {
      for (const detail of data.details) {
        if (!isRecord(detail)) continue;
        if (typeof detail.issue === 'string') issues.push(detail.issue);
        if (typeof detail.field === 'string') fields.push(detail.field);
      }
    }
  }
  return new PayPalCheckoutError(status, issues, fields);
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

function headerValue(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  return value && value.length > 0 ? value : null;
}

/** Signature check body. `webhook_event` is the raw request bytes, not a re-serialized object. */
function verifySignatureBody(headers: Headers, webhookId: string, rawPayload: string): string {
  const algo = headerValue(headers, 'paypal-auth-algo');
  const certUrl = headerValue(headers, 'paypal-cert-url');
  const transmissionId = headerValue(headers, 'paypal-transmission-id');
  const transmissionSig = headerValue(headers, 'paypal-transmission-sig');
  const transmissionTime = headerValue(headers, 'paypal-transmission-time');
  if (!algo || !certUrl || !transmissionId || !transmissionSig || !transmissionTime) {
    throw new Error('PayPal webhook is missing signature headers.');
  }
  return (
    `{"auth_algo":${JSON.stringify(algo)},` +
    `"cert_url":${JSON.stringify(certUrl)},` +
    `"transmission_id":${JSON.stringify(transmissionId)},` +
    `"transmission_sig":${JSON.stringify(transmissionSig)},` +
    `"transmission_time":${JSON.stringify(transmissionTime)},` +
    `"webhook_id":${JSON.stringify(webhookId)},` +
    `"webhook_event":${rawPayload}}`
  );
}

function relatedOrderId(resource: Record<string, unknown>): string | null {
  if (!isRecord(resource.supplementary_data) || !isRecord(resource.supplementary_data.related_ids)) return null;
  const orderId = resource.supplementary_data.related_ids.order_id;
  return typeof orderId === 'string' && orderId.length > 0 ? orderId : null;
}

function amountCentsOf(amount: unknown): { cents: number; currency: string } | null {
  if (!isRecord(amount) || typeof amount.value !== 'string' || typeof amount.currency_code !== 'string') return null;
  const cents = toMinorUnits(Number(amount.value), amount.currency_code);
  if (!Number.isFinite(cents)) return null;
  return { cents, currency: amount.currency_code.toLowerCase() };
}

function paymentsOf(order: unknown): Record<string, unknown> | null {
  if (!isRecord(order) || !Array.isArray(order.purchase_units) || !isRecord(order.purchase_units[0])) return null;
  const payments = order.purchase_units[0].payments;
  return isRecord(payments) ? payments : null;
}

function completedRefundCents(order: unknown): { cents: number; currency: string | null; captureId: string | null } {
  const payments = paymentsOf(order);
  const refunds = payments && Array.isArray(payments.refunds) ? payments.refunds : [];
  let cents = 0;
  let currency: string | null = null;
  for (const refund of refunds) {
    if (!isRecord(refund) || refund.status !== 'COMPLETED') continue;
    const money = amountCentsOf(refund.amount);
    if (!money) continue;
    cents += money.cents;
    currency ??= money.currency;
  }
  const captures = payments && Array.isArray(payments.captures) ? payments.captures : [];
  let captureId: string | null = null;
  for (const capture of captures) {
    if (isRecord(capture) && typeof capture.id === 'string' && capture.id.length > 0) {
      captureId = capture.id;
      break;
    }
  }
  return { cents, currency, captureId };
}

async function paypalAuthed(
  config: PayPalConfig,
  path: string,
  init: { method: string; body?: string; requestId?: string },
): Promise<Response> {
  const token = await getAccessToken(config);
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.requestId) headers['PayPal-Request-Id'] = init.requestId;
  return paypalFetch(config)(`${payPalBaseUrl(paypalEnv(config))}${path}`, {
    method: init.method,
    headers,
    body: init.body,
  });
}

async function paidOrderFromPending(
  db: TenantDb,
  orderId: string,
  captureId: string,
  amountCents: number | null,
  currency: string | null,
): Promise<PaidOrderInput | null> {
  const pending = await getPendingByHash(db, orderId);
  if (!pending || pending.backend !== 'paypal') return null;
  const matches =
    amountCents === pending.amount_total_cents &&
    currency === pending.currency.toLowerCase();
  if (!matches) return null;
  return { ...pendingToPaidOrder(pending), paymentMethod: 'paypal', providerPaymentId: captureId };
}

export function createPayPalProvider(db: TenantDb, config: PayPalConfig): PaymentProvider {
  return {
    async createCheckout(params: CreateCheckoutParams): Promise<{ url: string }> {
      const currency = (params.lineItems[0]?.currency ?? 'usd').toUpperCase();
      const fmt = (cents: number) => formatPayPalAmount(cents, currency);
      const itemTotalCents = params.lineItems.reduce((sum, line) => sum + line.amountCents * line.quantity, 0);
      const shippingCents = params.selectedShipping?.amountCents ?? 0;
      const discountCents = Math.min(itemTotalCents, Math.max(0, params.discountCents ?? 0));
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
      if (!res.ok) {
        const error = payPalErrorFromBody(res.status, data);
        console.error(
          JSON.stringify({ event: 'paypal_order_create_failed', status: error.status, issues: error.issues, fields: error.fields }),
        );
        throw error;
      }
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
        itemsJson: stampDiscountCents(params.orderItemsJson ?? null, discountCents),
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

    async verifyWebhook(payload: string, headers: Headers): Promise<WebhookResult> {
      if (!config.webhookId) throw new Error('PayPal webhook id is not configured.');
      const res = await paypalAuthed(config, '/v1/notifications/verify-webhook-signature', {
        method: 'POST',
        body: verifySignatureBody(headers, config.webhookId, payload),
      });
      const verified = await readJson(res);
      if (!res.ok || !isRecord(verified) || verified.verification_status !== 'SUCCESS') {
        throw new Error('PayPal webhook verification failed.');
      }
      let event: unknown;
      try {
        event = JSON.parse(payload);
      } catch {
        throw new Error('PayPal webhook event was not valid JSON.');
      }
      if (!isRecord(event) || typeof event.event_type !== 'string' || !isRecord(event.resource)) {
        return { type: 'paypal.unknown' };
      }
      const eventType = event.event_type;
      const resource = event.resource;
      const eventId = typeof event.id === 'string' ? event.id : '';

      if (eventType === 'CHECKOUT.ORDER.APPROVED') {
        const orderId = typeof resource.id === 'string' ? resource.id : '';
        if (!orderId) throw new Error('PayPal approval is missing the order id.');
        await capturePayPalOrder(config, orderId);
        return { type: eventType };
      }

      if (eventType === 'PAYMENT.CAPTURE.DENIED') {
        const orderId = relatedOrderId(resource);
        const pending = orderId ? await getPendingByHash(db, orderId) : null;
        const reservationId = pending?.reservation_id ?? pending?.public_id;
        return { type: eventType, releaseReservationId: reservationId ?? undefined };
      }

      if (eventType === 'PAYMENT.CAPTURE.COMPLETED') {
        const orderId = relatedOrderId(resource);
        const captureId = typeof resource.id === 'string' ? resource.id : '';
        const money = amountCentsOf(resource.amount);
        if (!orderId || !captureId) return { type: eventType };
        const order = await paidOrderFromPending(db, orderId, captureId, money?.cents ?? null, money?.currency ?? null);
        return order ? { type: eventType, settlePendingPaymentId: orderId, order } : { type: eventType };
      }

      if (eventType === 'PAYMENT.CAPTURE.REFUNDED' || eventType === 'PAYMENT.CAPTURE.REVERSED') {
        const orderId = relatedOrderId(resource);
        if (!orderId || !eventId) return { type: eventType };
        const lookup = await paypalAuthed(config, `/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
          method: 'GET',
        });
        if (!lookup.ok) throw new Error(`PayPal order lookup failed: ${lookup.status}`);
        const summed = completedRefundCents(await readJson(lookup));
        if (!summed.captureId) return { type: eventType };
        return {
          type: eventType,
          refundSync: {
            eventId,
            providerPaymentId: summed.captureId,
            cumulativeRefundedCents: summed.cents,
            currency: summed.currency,
          },
        };
      }

      return { type: eventType };
    },

    async refund(orderId: string): Promise<void> {
      const lookup = await paypalAuthed(config, `/v2/checkout/orders/${encodeURIComponent(orderId)}`, {
        method: 'GET',
      });
      if (!lookup.ok) throw new Error(`PayPal order lookup failed: ${lookup.status}`);
      const captureId = completedRefundCents(await readJson(lookup)).captureId;
      if (!captureId) throw new Error('PayPal order has no capture to refund.');
      const res = await paypalAuthed(config, `/v2/payments/captures/${encodeURIComponent(captureId)}/refund`, {
        method: 'POST',
        body: '{}',
        requestId: `refund-${orderId}`,
      });
      if (!res.ok) throw new Error(`PayPal refund failed: ${res.status}`);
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
