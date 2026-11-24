import { getEdition, type Edition } from './edition';

/**
 * Feature flags. A flag says whether a capability is switched on for this edition; the capability itself lives in
 * its own feature folder. Code asks `getFlags().name`, never the edition directly, so a flag can later be driven from
 * somewhere else without touching its readers.
 *
 * Only `planLimits` is acted on today. `usageMetering` is read by features/usage/meter.ts and stays false in both
 * editions until R4 (rollup and budgets) turns it on for 'hosted'. With it off the meter does no work. The rest
 * are named here so the later work (the public API, webhooks, bookings) has a switch to hang off, and stay off
 * until that work lands.
 */
export interface FeatureFlags {
  /** Enforce the limits in plans.json against a store's plan. Hosted only: a self-hoster has no plans. */
  planLimits: boolean;
  /** Count requests per store. Read by features/usage/meter.ts. Stays false until R4 turns it on for hosted. */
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
    usageMetering: false,
    publicApi: false,
    webhooks: false,
    bookings: false,
  });
}

/** The flags for this Worker's edition. */
export function getFlags(): Readonly<FeatureFlags> {
  return flagsFor(getEdition());
}
