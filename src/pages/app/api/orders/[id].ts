import { currentTenant } from '../../../../features/tenant/context';
import { storeBaseUrl } from '../../../../features/tenant/storeUrl';
import { tenantDb } from '../../../../features/tenant/context';
import type { APIRoute } from 'astro';
import {
  getOrder,
  getOrderByPublicId,
  fulfillOrder,
  unfulfillOrder,
  type ShippingAddress,
  resolveInventoryException,
} from '../../../../features/orders/db';
import { getSecret } from '../../../../features/secrets/store';
import { setSetting } from '../../../../features/settings/db';
import {
  carrierCodeFor,
  fetchLabelRates,
  findTransactionForRate,
  getShipmentRates,
  parseParcelForm,
  purchaseLabel,
  type ShipFrom,
} from '../../../../features/shipping/labels.ts';
import {
  claimPurchase,
  discardLabelAttempt,
  forceDiscardLabelAttempt,
  getLabelRecord,
  isPurchaseStale,
  markLabelFailed,
  markLabelUncertain,
  recordPurchased,
  recordQuote,
  recordRefundedAttempt,
} from '../../../../features/shipping/labelStore';
import { queueNotification } from '../../../../features/email/outboxStore';
import {
  recordExternalRefund,
  syncProviderRefund,
  voidRecordedRefund,
  acknowledgeRefundReview,
  refundableCents,
  openReviewIfOverRefunded,
  getRefundByPublicId,
} from '../../../../features/refunds/db';
import { sendRefundNotice } from '../../../../features/refunds/notify';
import { getEmailProvider } from '../../../../features/email';
import { reissueGuestAccess } from '../../../../features/orders/guestAccess.ts';
import { deliverOrderNotifications } from '../../../../features/email/outbox';
import { getStoreSettings } from '../../../../features/settings/db';
import { shouldSendCustomerOrderEmail } from '../../../../features/email/orderPolicy';
import { getPaymentProvider, type PaymentMethod } from '../../../../features/payments';
import { formatPrice } from '../../../../config';
import { parseOrderOrLegacyPublicId, parsePublicId } from '../../../../features/ids/publicId';
import { audit } from '../../../../features/auth/audit';
import { can } from '../../../../features/auth/roles';
import { adminPath } from '../../../../config/addressing';
import { loadEproloSettings, pushOrderNow } from '../../../../features/suppliers/eprolo/runtime';

export const prerender = false;

const PUSH_SKIPPED = {
  missing: 'Order not found.',
  demo: 'Demo orders are never sent to EPROLO.',
  not_paid: 'Only paid orders can be sent to EPROLO.',
  not_linked: 'None of this order’s products are linked to EPROLO.',
  already: 'This order is already with EPROLO (or a push is in progress).',
} as const;

/** Actions that move or reconcile money: owner and platform only. */
const MONEY_ACTIONS = new Set(['refund', 'record_refund', 'sync_refund', 'void_refund', 'review_refund', 'eprolo_push']);

// POST /app/api/orders/:id — fulfill, unfulfill, refund, or reissue the guest
// link. :id is the order public ID (ord_ or a preserved legacy shape); numeric
// row ids are not accepted.
export const POST: APIRoute = async ({ request, params, locals, redirect }) => {
  // The gate admits staff to the order API (capability 'orders'). Money movement is owner and platform only, so
  // the refund actions re-check the role here, before anything is looked up: this route mixes privileges. The
  // body is read from a clone so the handler below can read it again.
  const peek = String((await request.clone().formData()).get('_action'));
  if (MONEY_ACTIONS.has(peek) && !can(locals.admin?.role, 'refunds')) {
    return new Response('Forbidden.', { status: 403 });
  }
  const publicId = parseOrderOrLegacyPublicId(params.id, 'order');
  const existing = publicId ? await getOrderByPublicId(tenantDb(), publicId) : null;
  if (!existing) return new Response('Not found', { status: 404 });
  const id = existing.id;

  const form = await request.formData();
  const action = String(form.get('_action'));
  const back = redirect(adminPath(`/orders/${publicId}`), 303);

  if (action === 'unfulfill') {
    await unfulfillOrder(tenantDb(), id);
    await audit(locals.admin, 'order_unfulfilled', publicId, undefined, request);
    return back;
  }

  const fail = (msg: string) =>
    redirect(adminPath(`/orders/${publicId}?error=${encodeURIComponent(msg)}`), 303);
  const notice = (msg: string) =>
    redirect(adminPath(`/orders/${publicId}?notice=${encodeURIComponent(msg)}`), 303);
  const cents = () => {
    const raw = String(form.get('amount') ?? '').trim();
    // Merchants type dollars; everything downstream is cents.
    const n = Math.round(Number(raw) * 100);
    return Number.isFinite(n) ? n : NaN;
  };
  // Who acted comes from the verified session, never from a form field the client controls.
  const admin = locals.admin?.email ?? null;
  const note = String(form.get('note') ?? '').trim() || null;
  const reason = String(form.get('reason') ?? '').trim() || null;

  if (action === 'resolve_inventory_exception') {
    const exceptionId = parsePublicId(form.get('exception_id'), 'inventoryException');
    if (!exceptionId) return fail('Invalid inventory exception.');
    const resolved = await resolveInventoryException(tenantDb(), id, exceptionId);
    return resolved ? notice('Inventory exception marked reconciled.') : fail('That inventory exception is already resolved or does not belong to this order.');
  }

  // Rotate the guest access token and email the customer the replacement link.
  // The token itself NEVER appears in admin output — the queued customer email
  // is the only delivery path. Reissue applies to settled orders with a
  // revocable registry token; anything else is refused with a reason.
  if (action === 'reissue_link') {
    if (!existing.email) {
      return fail(
        'This order has no customer email, so a new link cannot be delivered. Nothing was changed.',
      );
    }
    if (!shouldSendCustomerOrderEmail(existing.payment_method)) {
      return fail('Demo orders never email customers, so their link cannot be reissued.');
    }
    if (!existing.public_id?.startsWith('ord_')) {
      // A legacy order's guest link IS its preserved public ID — there is no
      // registry token to rotate.
      return fail('This order predates revocable guest links and cannot be reissued.');
    }
    // Rotation kills every old link the instant it lands, so refuse up front
    // when no email provider could deliver the replacement — otherwise the
    // customer would lose access with nothing on the way.
    if (!(await getEmailProvider(await getStoreSettings(tenantDb())))) {
      return fail(
        'Email is not configured, so the replacement link could not be delivered. Nothing was changed.',
      );
    }
    // Atomic: rotates the token AND queues the versioned
    // guest-link-reissue:<generation> notification in one D1 batch; refuses
    // unsettled checkouts (and unknown registry rows).
    const reissued = await reissueGuestAccess(tenantDb(), existing.public_id);
    if (!reissued) {
      return fail('Only settled orders with a guest link can be reissued.');
    }
    try {
      await deliverOrderNotifications(tenantDb(), id, storeBaseUrl(currentTenant()));
    } catch (err) {
      // The row stays queued; the piggyback sweep will retry it.
      console.error('Guest-link reissue delivery failed:', err);
    }
    return notice(
      'The old order links no longer work. A new link is being emailed to the customer.',
    );
  }

  // Refund through the provider. Moves money.
  if (action === 'refund') {
    const order = await getOrder(tenantDb(), id);
    if (!order?.provider_session_id) return back;

    // Local guards first, before building a provider client: constructing one
    // throws when the rail isn't fully configured, and a request we were going
    // to reject anyway shouldn't surface as a 500 with no explanation.
    //
    // A refund already recorded by hand makes a full provider refund ambiguous:
    // we would be asking the provider for the whole total while part of it has
    // already gone back another way. The merchant should refund the remainder
    // in the provider's own dashboard, which syncs back automatically.
    if (order.external_refunded_cents > 0) {
      return fail(
        'This order already has a manually recorded refund. Issue the remaining amount in your payment provider’s dashboard — it will sync back here automatically.',
      );
    }
    if (refundableCents(order) <= 0) return fail('This order is already fully refunded.');

    try {
      // NULL predates payment_method and was always Stripe. Falling through to
      // the store's CURRENT default would send a legacy card refund at whatever
      // rail happens to be configured now.
      const provider = await getPaymentProvider(
        (order.payment_method ?? 'stripe') as PaymentMethod,
      );
      if (!provider.refund) {
        return fail(
          'Refunds are not supported for this payment method — return the money yourself, then use "Record refund".',
        );
      }
      await provider.refund(order.provider_session_id);
    } catch (err) {
      return fail(`Refund failed: ${(err as Error).message}`);
    }
    // Absolute, not additive: the provider now holds the full total. The
    // charge.refunded webhook that follows reports the same number and is
    // therefore a no-op rather than a second refund.
    const synced = await syncProviderRefund(tenantDb(), {
      orderId: id,
      cumulativeRefundedCents: order.amount_total_cents,
      provider: order.payment_method ?? 'stripe',
      idempotencyKey: `admin:provider-refund:${id}:${order.amount_total_cents}`,
      reason: reason ?? 'Full refund issued from minshop',
      createdBy: admin,
    });
    // Precisely because that webhook is a no-op, it will not mail the customer
    // either — so this path has to. Whichever of the two recognises the money
    // first sends exactly one notice.
    if (synced.ok && synced.advanced) {
      await sendRefundNotice(id, synced.deltaCents, storeBaseUrl(currentTenant()));
      await audit(locals.admin, 'refund', publicId, { cents: synced.deltaCents, provider: order.payment_method ?? 'stripe' }, request);
    }
    return back;
  }

  // Record money already returned outside the provider. Moves no money.
  if (action === 'record_refund') {
    const order = await getOrder(tenantDb(), id);
    if (!order) return fail('Order not found.');
    const amount = cents();
    if (!Number.isFinite(amount) || amount <= 0) return fail('Enter a refund amount above zero.');

    const result = await recordExternalRefund(tenantDb(), {
      orderId: id,
      amountCents: amount,
      // Same order + amount + note submitted twice is a double-click, not two
      // refunds. A merchant who really means two identical refunds can add a
      // distinguishing note.
      idempotencyKey: `manual:${id}:${amount}:${note ?? ''}`,
      kind: order.payment_method === 'demo' ? 'demo' : 'manual_external',
      provider: order.payment_method,
      reason,
      note,
      createdBy: admin,
    });

    if (!result.ok) {
      if (result.reason === 'duplicate') {
        return fail('That refund is already recorded — nothing was changed.');
      }
      if (result.reason === 'insufficient_balance') {
        return fail(
          `That is more than the remaining refundable balance (${formatPrice(refundableCents(order))}).`,
        );
      }
      if (result.reason === 'invalid_amount') return fail('Enter a refund amount above zero.');
      return fail('This order cannot be refunded.');
    }
    // sendRefundNotice applies the demo rule itself, so demo orders stay silent.
    await sendRefundNotice(id, amount, storeBaseUrl(currentTenant()));
    await audit(locals.admin, 'refund_recorded', publicId, { cents: amount }, request);
    return back;
  }

  // Reconcile a refund the merchant made in the provider's own dashboard, for
  // when the webhook never arrived. Absolute: this is the provider's total.
  if (action === 'sync_refund') {
    const order = await getOrder(tenantDb(), id);
    if (!order) return fail('Order not found.');
    const amount = cents();
    if (!Number.isFinite(amount) || amount < 0) return fail('Enter the total refunded so far.');
    if (amount > order.amount_total_cents) {
      return fail('That is more than the order total.');
    }

    const result = await syncProviderRefund(tenantDb(), {
      orderId: id,
      cumulativeRefundedCents: amount,
      provider: order.payment_method ?? 'stripe',
      idempotencyKey: `admin:sync:${id}:${amount}`,
      providerRefundId: String(form.get('provider_refund_id') ?? '').trim() || null,
      reason: reason ?? 'Synced by hand from the provider dashboard',
      createdBy: admin,
    });

    if (!result.ok) return fail('This order cannot be reconciled.');
    if (!result.advanced) {
      return fail('That total is already recorded — nothing was changed.');
    }
    // The provider total can be individually valid yet exceed the order once
    // added to what was recorded by hand. The generated aggregate clamps, so
    // without this the conflict would be absorbed silently — the webhook path
    // has always checked, and this path must too.
    const conflict = await openReviewIfOverRefunded(tenantDb(), id);
    await sendRefundNotice(id, result.deltaCents, storeBaseUrl(currentTenant()));
    await audit(locals.admin, 'refund_synced', publicId, { total_cents: amount }, request);
    if (conflict) {
      return fail(
        'Recorded, but the provider total plus refunds recorded here now exceeds the order total. Review the refunds on this order.',
      );
    }
    return back;
  }

  // Correct a mistaken manual entry. Moves no money. The form submits the
  // refund's public ID (rfnd_ or a preserved legacy UUID); resolution happens
  // here at the boundary and the ledger write stays integer.
  if (action === 'void_refund') {
    const refundPublicId = parseOrderOrLegacyPublicId(form.get('refund_id'), 'refund');
    const target = refundPublicId ? await getRefundByPublicId(tenantDb(), refundPublicId) : null;
    if (!target || target.order_id !== id) return fail('Invalid refund.');
    const result = await voidRecordedRefund(tenantDb(), {
      refundId: target.id,
      idempotencyKey: `void:${target.id}`,
      reason,
      createdBy: admin,
    });
    if (!result.ok) {
      return fail(
        result.reason === 'duplicate'
          ? 'That entry has already been voided.'
          : 'Only manually recorded refunds can be voided.',
      );
    }
    await audit(locals.admin, 'refund_voided', publicId, { refund: refundPublicId }, request);
    return back;
  }

  if (action === 'review_refund') {
    await acknowledgeRefundReview(tenantDb(), id, admin);
    return back;
  }

  // Place (or retry) this order with EPROLO. Spends the merchant's supplier balance, hence MONEY_ACTIONS. The
  // supplier_orders claim makes a double click or a race with the auto-push a no-op rather than a second order.
  if (action === 'eprolo_push') {
    if (!(await loadEproloSettings(tenantDb())).enabled) return fail('Turn on EPROLO in Settings > Suppliers first.');
    const outcome = await pushOrderNow(tenantDb(), id);
    if (outcome.status === 'pushed') {
      await audit(locals.admin, 'supplier_order_pushed', publicId, { supplier: 'eprolo', external: outcome.externalOrderId }, request);
      return notice(`Order sent to EPROLO${outcome.externalOrderId ? ` (#${outcome.externalOrderId})` : ''}.`);
    }
    if (outcome.status === 'failed') return fail(`EPROLO push failed: ${outcome.error}`);
    return fail(PUSH_SKIPPED[outcome.reason]);
  }

  /** Attempt outbox delivery of the shipped notice; true iff an email will go. */
  const queueShippedDelivery = async (orderId: number): Promise<boolean> => {
    const settings = await getStoreSettings(tenantDb());
    const order = await getOrder(tenantDb(), orderId);
    const willEmail =
      !!order?.email &&
      shouldSendCustomerOrderEmail(order.payment_method) &&
      !!(await getEmailProvider(settings));
    if (willEmail) {
      try {
        await deliverOrderNotifications(tenantDb(), orderId, storeBaseUrl(currentTenant()), settings);
      } catch (err) {
        // Row stays queued; the piggyback sweep retries it.
        console.error('Shipped-notification delivery failed:', err);
      }
    }
    return willEmail;
  };

  // ── Shipping labels ────────────────────────────────────────────────────────
  // Buying moves money on the merchant's Shippo account, so every step runs
  // through the shipping_labels state machine: one row per order, conditional
  // claims, and an explicit human gate for ambiguous outcomes. The shipment id
  // is NEVER taken from the request — only from this order's own row.

  if (action === 'label_discard') {
    // Quotes and definitively-failed attempts only. A SUBMITTED purchase may
    // still be completing at Shippo — only reconciliation can settle those.
    return (await discardLabelAttempt(tenantDb(), id))
      ? notice('Label attempt discarded. You can fetch rates again.')
      : fail('There is no discardable label attempt — a submitted purchase must be reconciled with Shippo instead.');
  }

  if (action === 'label_force_discard') {
    // The risk-bearing override, chosen by a human who has read what it costs:
    // deleting a submitted attempt ends the single-shot guarantee for this
    // order — if the lost request completes after all, its label will exist
    // only at Shippo. Reconciliation is always the safe path; this exists for
    // attempts whose POST plausibly never left the building.
    return (await forceDiscardLabelAttempt(tenantDb(), id))
      ? notice(
          'Attempt force-discarded. If the original request did reach Shippo, its label will appear only in your Shippo dashboard.',
        )
      : fail('There is no submitted attempt to force-discard.');
  }

  // Ask Shippo what actually happened to a submitted-but-unsettled attempt.
  // This is the ONLY path that reopens (proven no purchase → 'failed') or
  // durably records (found a SUCCESS transaction → same guarded completion as
  // a live purchase) an ambiguous attempt.
  if (action === 'label_reconcile') {
    const token = await getSecret(tenantDb(), 'shippo_api_key');
    if (!token) return fail('Add a Shippo API token in Settings first.');
    const record = await getLabelRecord(tenantDb(), id);
    const settleable =
      record &&
      record.claim_token &&
      record.rate_id &&
      (record.status === 'uncertain' || (record.status === 'purchasing' && isPurchaseStale(record)));
    if (!record || !settleable) {
      return fail('There is no unsettled label attempt to reconcile.');
    }

    // Provider/service/amount come from the shipment's own rate list — the
    // transaction record does not carry them.
    const rates = await getShipmentRates(token, record.shipment_id);
    const rate = rates.ok ? rates.value.find((r) => r.rateId === record.rate_id) : null;
    const outcome = await findTransactionForRate(
      token,
      record.rate_id!,
      rate?.provider ?? record.provider ?? 'Carrier',
    );
    if (!outcome.ok) return fail(`Could not reconcile with Shippo: ${outcome.error}`);

    if (outcome.value.state === 'pending') {
      return fail(
        'Shippo has no settled answer yet — the purchase may still be processing or not yet visible. Try again shortly; nothing was changed.',
      );
    }
    if (outcome.value.state === 'refunded') {
      // Bought, then refunded at the provider: record the original transaction
      // for the audit trail; only that recording reopens quoting.
      const refFound = outcome.value.label;
      const audited = await recordRefundedAttempt(tenantDb(), id, record.claim_token!, {
        transactionId: refFound.transactionId,
        provider: refFound.provider,
        service: rate?.service ?? record.service ?? '',
        amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
        trackingNumber: refFound.trackingNumber,
        labelUrl: refFound.labelUrl,
        carrierCode: carrierCodeFor(refFound.provider),
      });
      if (!audited) return fail('The attempt changed state while reconciling — reload and check again.');
      return notice(
        `Shippo shows the label was purchased and then refunded (transaction ${refFound.transactionId}). Recorded — you can fetch rates again.`,
      );
    }
    if (outcome.value.state === 'none') {
      const failed = await markLabelFailed(
        tenantDb(),
        id,
        record.claim_token!,
        'Reconciled with Shippo: the attempt terminated in ERROR without purchasing.',
      );
      if (!failed) {
        return fail('The attempt changed state while reconciling — reload and check again.');
      }
      return notice('Shippo explicitly reports the attempt failed without purchasing. You can fetch rates again.');
    }
    const found = outcome.value.label;
    const recorded = await recordPurchased(tenantDb(), id, record.claim_token!, {
      transactionId: found.transactionId,
      provider: found.provider,
      service: rate?.service ?? record.service ?? '',
      amountCents: rate?.amountCents ?? record.amount_cents ?? 0,
      trackingNumber: found.trackingNumber,
      labelUrl: found.labelUrl,
      carrierCode: carrierCodeFor(found.provider),
    });
    if (!recorded.recorded) {
      return fail('The attempt changed state while reconciling — reload and check again.');
    }
    if (!recorded.orderFulfilled) {
      return notice(
        `Label ${found.trackingNumber} recovered from Shippo and recorded — but the order refused fulfillment (refunded or already fulfilled). Reconcile the shipment by hand.`,
      );
    }
    await queueShippedDelivery(id);
    return notice(
      `Label ${found.trackingNumber} recovered from Shippo, recorded, and the order fulfilled.`,
    );
  }

  if (action === 'label_rates' || action === 'buy_label') {
    const token = await getSecret(tenantDb(), 'shippo_api_key');
    if (!token) return fail('Add a Shippo API token in Settings first.');
    if (!existing.ship_address) return fail('This order has no shipping address.');
    let raw: ShippingAddress;
    try {
      raw = JSON.parse(existing.ship_address) as ShippingAddress;
    } catch {
      return fail('This order’s shipping address could not be read.');
    }
    // The snapshot's fields are nullable (provider shapes vary); a label needs
    // the essentials, so refuse with the gap named rather than 500 at Shippo.
    if (!raw.name || !raw.line1 || !raw.city || !raw.postal || !raw.country) {
      return fail(
        'This order’s shipping address is incomplete — a label needs name, street, city, postal code, and country.',
      );
    }
    const shipTo = {
      name: raw.name,
      line1: raw.line1,
      line2: raw.line2,
      city: raw.city,
      state: raw.state,
      postal: raw.postal,
      country: raw.country,
      email: existing.email,
    };

    if (action === 'label_rates') {
      const from: ShipFrom = {
        name: String(form.get('from_name') ?? '').trim(),
        street1: String(form.get('from_street1') ?? '').trim(),
        city: String(form.get('from_city') ?? '').trim(),
        state: String(form.get('from_state') ?? '').trim(),
        zip: String(form.get('from_zip') ?? '').trim(),
        country: String(form.get('from_country') ?? '').trim().toUpperCase(),
      };
      if (!from.name || !from.street1 || !from.city || !from.zip || from.country.length !== 2) {
        return fail('Fill in the complete ship-from address (2-letter country).');
      }
      // Domestic only, for now: an international label needs a customs
      // declaration (contents, values, phone numbers) this flow does not
      // collect, so Shippo would refuse or the parcel would stall at export.
      if (from.country !== shipTo.country.toUpperCase()) {
        return fail(
          `International labels aren’t supported yet (this order ships to ${shipTo.country.toUpperCase()}). Buy this label in your Shippo dashboard, then record the tracking number here.`,
        );
      }
      const settings = await getStoreSettings(tenantDb());
      const parsed = parseParcelForm(
        {
          length: String(form.get('parcel_length') ?? ''),
          width: String(form.get('parcel_width') ?? ''),
          height: String(form.get('parcel_height') ?? ''),
          weight: String(form.get('parcel_weight') ?? ''),
        },
        settings.weightUnit,
      );
      if (!parsed.parcel) return fail(parsed.error ?? 'Check the parcel fields.');

      // Remember for next time regardless of whether a label gets bought.
      await setSetting(tenantDb(), 'ship_from', JSON.stringify(from));
      await setSetting(
        tenantDb(),
        'parcel_default',
        JSON.stringify({
          length: parsed.parcel.length,
          width: parsed.parcel.width,
          height: parsed.parcel.height,
        }),
      );

      const rates = await fetchLabelRates(
        token,
        from,
        shipTo,
        parsed.parcel,
        settings.weightUnit,
        existing.public_id,
      );
      if (!rates.ok) return fail(rates.error);
      // The quote binds to THIS order in D1. Refusal means a purchase is in
      // progress, done, or the order is no longer labelable (unpaid, fulfilled,
      // pickup) — nothing was charged either way.
      if (!(await recordQuote(tenantDb(), id, rates.value.shipmentId))) {
        return fail('This order can’t fetch rates right now — a label purchase already exists or the order is no longer eligible.');
      }
      return back;
    }

    // buy_label — the claim flips this order's quote to 'purchasing'; exactly
    // one concurrent submit wins, and the shipment bought from is the row's.
    const rateId = String(form.get('rate') ?? '').trim();
    if (!rateId) return fail('Pick a rate first.');
    const claim = await claimPurchase(tenantDb(), id, rateId);
    if (!claim) {
      return fail('No open quote to purchase — fetch rates first (or a purchase is already under way).');
    }
    const rates = await getShipmentRates(token, claim.shipmentId);
    if (!rates.ok) {
      await markLabelFailed(tenantDb(), id, claim.claimToken, rates.error);
      return fail(rates.error);
    }
    const rate = rates.value.find((r) => r.rateId === rateId);
    if (!rate) {
      await markLabelFailed(tenantDb(), id, claim.claimToken, 'Selected rate no longer offered.');
      return fail('That rate is no longer offered. Fetch rates again.');
    }

    const bought = await purchaseLabel(token, rate.rateId, rate.provider, existing.public_id);
    if (!bought.ok) {
      if (bought.uncertain) {
        // The charge MAY have landed. Park it — never auto-retry a purchase —
        // and point the merchant at the dashboard record (tagged with the
        // order id via metadata) before they explicitly discard.
        await markLabelUncertain(tenantDb(), id, claim.claimToken, bought.error);
        return fail(
          `Shippo’s answer was lost mid-purchase (${bought.error}) — the label MAY have been bought. Use “Reconcile with Shippo” on this order to settle it either way.`,
        );
      }
      await markLabelFailed(tenantDb(), id, claim.claimToken, bought.error);
      return fail(bought.error);
    }

    // One batch: label row, guarded fulfillment, label URL, and the durable
    // shipped-notification row. A crash after the charge can no longer leave a
    // paid label unrecorded, and the email survives via the outbox sweep.
    const recorded = await recordPurchased(tenantDb(), id, claim.claimToken, {
      transactionId: bought.value.transactionId,
      provider: rate.provider,
      service: rate.service,
      amountCents: rate.amountCents,
      trackingNumber: bought.value.trackingNumber,
      labelUrl: bought.value.labelUrl,
      carrierCode: carrierCodeFor(bought.value.provider),
    });
    if (!recorded.recorded) {
      // This attempt was superseded (its lease expired and it was discarded)
      // while Shippo processed it — the label exists ONLY at Shippo. Nothing
      // here was touched, by design; the charge still needs human eyes.
      return fail(
        `A label (${bought.value.trackingNumber}) was purchased by an attempt that had already been discarded — it is not recorded here. Reconcile it in your Shippo dashboard (order ${existing.public_id}).`,
      );
    }
    if (!recorded.orderFulfilled) {
      // The charge is real and saved, but the order refused fulfillment — it
      // was refunded or otherwise changed state while the provider call was in
      // flight. No shipped email was queued. Say so — pretending this
      // succeeded is how paid labels get lost.
      return fail(
        `Label ${bought.value.trackingNumber} was purchased and saved, but the order could not be marked fulfilled with it — it changed state meanwhile (refunded?). No customer email was sent. Reconcile by hand.`,
      );
    }
    const willEmail = await queueShippedDelivery(id);
    return notice(
      `Label purchased (${rate.provider} ${rate.service}). Tracking ${bought.value.trackingNumber} recorded. ${
        willEmail
          ? 'The tracking email to the customer has been queued.'
          : 'No customer email will be sent (demo order, no address, or email not configured).'
      }`,
    );
  }

  // Fulfill
  const carrier = String(form.get('carrier') ?? '').trim() || null;
  const trackingNumber = String(form.get('tracking_number') ?? '').trim() || null;
  if (!(await fulfillOrder(tenantDb(), id, carrier, trackingNumber))) {
    return fail(
      'This order has a label purchase in progress or awaiting reconciliation — finish or discard that first.',
    );
  }

  // Durable shipped notice: queue + attempt now; a failed send is retried by
  // the outbox sweep instead of vanishing into a log line. Demo orders and
  // orders without an email are marked skipped by the deliverer itself.
  await queueNotification(tenantDb(), id, 'order-shipped');
  await audit(locals.admin, 'order_fulfilled', publicId, { carrier, trackingNumber }, request);
  try {
    await deliverOrderNotifications(tenantDb(), id, storeBaseUrl(currentTenant()));
  } catch (err) {
    console.error('Shipped-notification delivery failed:', err);
  }

  return back;
};
