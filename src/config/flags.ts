import { getEdition, type Edition } from './edition';

/**
 * Feature flags. A flag says whether a capability is switched on for this edition; the capability itself lives in
 * its own feature folder. Code asks `getFlags().name`, never the edition directly, so a flag can later be driven from
 * somewhere else without touching its readers.
 *
 * `planLimits` and `usageMetering` are acted on. The meter (features/usage/meter.ts) and the usage-rollup
 * job (features/usage/rollup.ts) both read `usageMetering`. It is on for hosted and off for self-host, so a
 * local Worker does not query Analytics Engine. The rest are named here so the later work (the public API,
 * webhooks, bookings) has a switch to hang off, and stay off until that work lands.
 */
export interface FeatureFlags {
  /** Enforce the limits in plans.json against a store's plan. Hosted only: a self-hoster has no plans. */
  planLimits: boolean;
  /** Count requests per store and roll them into the budget snapshot. On for hosted. Self-host stays off. */
  usageMetering: boolean;
  /** The REST API under /api/v1. */
  publicApi: boolean;
  /** Signed webhooks delivered from the event outbox. */
  webhooks: boolean;
  /** Bookings for business sites. */
  bookings: boolean;
}

/** Pure: the flags for an edition. */
export function flagsFor(edition: Edition): Readonly<FeatureFlags> {
  return Object.freeze({
    planLimits: edition === 'hosted',
    usageMetering: edition === 'hosted',
    publicApi: false,
    webhooks: false,
    bookings: false,
  });
}

/** The flags for this Worker's edition. */
export function getFlags(): Readonly<FeatureFlags> {
  return flagsFor(getEdition());
}
