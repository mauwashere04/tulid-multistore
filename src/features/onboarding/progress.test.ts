import { describe, expect, it } from 'vitest';
import { OWNER_UNAVAILABLE } from '../domains/capability';
import { matchesPolicyTerm } from './facts';
import {
  computeProgress,
  showsGuide,
  type GuideState,
  type SetupFacts,
} from './progress';
import { parseGuideState } from './state';

const facts = (patch: Partial<SetupFacts> = {}): SetupFacts => ({
  setupComplete: false,
  logo: false,
  activeProducts: 0,
  liveTheme: false,
  publishedPolicyPages: 0,
  shippingValid: false,
  paymentsReal: false,
  emailReady: false,
  hostnameCount: 0,
  domainSelfServe: false,
  domainReason: OWNER_UNAVAILABLE,
  ...patch,
});

const state = (patch: Partial<GuideState> = {}): GuideState => ({
  hidden: false,
  manualDone: [],
  skipped: [],
  ...patch,
});

const status = (id: string, value: ReturnType<typeof computeProgress>) =>
  value.steps.find((step) => step.id === id)?.status;

describe('setup guide progress', () => {
  it('detects each store fact as done or still open', () => {
    const open = computeProgress(facts(), state());
    for (const id of ['basics', 'logo', 'product', 'theme', 'policies', 'shipping', 'payments', 'email', 'domain']) {
      expect(status(id, open)).toBe('todo');
    }
    expect(status('basics', computeProgress(facts({ setupComplete: true }), state()))).toBe('done');
    expect(status('logo', computeProgress(facts({ logo: true }), state()))).toBe('done');
    expect(status('product', computeProgress(facts({ activeProducts: 1 }), state()))).toBe('done');
    expect(status('product', computeProgress(facts({ activeProducts: 0 }), state()))).toBe('todo');
    expect(status('theme', computeProgress(facts({ liveTheme: true }), state()))).toBe('done');
    expect(status('policies', computeProgress(facts({ publishedPolicyPages: 1 }), state()))).toBe('done');
    expect(status('policies', computeProgress(facts({ publishedPolicyPages: 0 }), state()))).toBe('todo');
    expect(status('shipping', computeProgress(facts({ shippingValid: true }), state()))).toBe('done');
    expect(status('payments', computeProgress(facts({ paymentsReal: true }), state()))).toBe('done');
    expect(status('email', computeProgress(facts({ emailReady: true }), state()))).toBe('done');
    expect(status('domain', computeProgress(facts({ hostnameCount: 1 }), state()))).toBe('done');
    expect(status('domain', computeProgress(facts({ hostnameCount: 0 }), state()))).toBe('todo');
    expect(status('preview', computeProgress(facts(), state({ manualDone: ['preview'] })))).toBe('done');
    expect(status('preview', computeProgress(facts(), state()))).toBe('todo');
    expect(status('golive', computeProgress(facts(), state({ manualDone: ['golive'] })))).toBe('done');
    expect(status('golive', computeProgress(facts(), state()))).toBe('todo');
  });

  it('leaves skipped steps out of the total and the percent', () => {
    const progress = computeProgress(facts({ setupComplete: true }), state({ skipped: ['logo'] }));
    expect(status('logo', progress)).toBe('skipped');
    expect(progress.total).toBe(10);
    expect(progress.done).toBe(1);
    expect(progress.percent).toBe(10);
  });

  it('keeps a detected step done when it was also skipped', () => {
    const progress = computeProgress(facts({ logo: true }), state({ skipped: ['logo'] }));
    expect(status('logo', progress)).toBe('done');
    expect(progress.total).toBe(11);
    expect(progress.done).toBe(1);
  });

  it('ignores manual done on detected steps and ignores unknown ids', () => {
    const progress = computeProgress(
      facts(),
      state({ manualDone: ['logo', 'product', 'not-a-step'], skipped: ['also-no', 'basics'] }),
    );
    expect(status('logo', progress)).toBe('todo');
    expect(status('product', progress)).toBe('todo');
    expect(status('basics', progress)).toBe('todo');
    expect(progress.steps).toHaveLength(11);
    expect(progress.total).toBe(11);
    expect(progress.done).toBe(0);
  });

  it('rounds the percent and treats zero steps as complete', () => {
    const one = computeProgress(facts({ setupComplete: true }), state());
    expect(one.done).toBe(1);
    expect(one.total).toBe(11);
    expect(one.percent).toBe(9);
    const none = computeProgress(facts(), state(), []);
    expect(none.total).toBe(0);
    expect(none.done).toBe(0);
    expect(none.percent).toBe(100);
    expect(none.complete).toBe(true);
    expect(none.firstOpenId).toBeNull();
  });

  it('is complete only when every counted step is done', () => {
    const open = computeProgress(facts({ setupComplete: true }), state());
    expect(open.complete).toBe(false);
    expect(open.firstOpenId).toBe('logo');
    const finished = computeProgress(
      facts({
        setupComplete: true,
        logo: true,
        activeProducts: 2,
        liveTheme: true,
        publishedPolicyPages: 1,
        shippingValid: true,
        paymentsReal: true,
        emailReady: true,
        hostnameCount: 1,
      }),
      state({ manualDone: ['preview', 'golive'] }),
    );
    expect(finished.complete).toBe(true);
    expect(finished.percent).toBe(100);
    expect(finished.firstOpenId).toBeNull();
    const withSkip = computeProgress(
      facts({
        setupComplete: true,
        activeProducts: 1,
        liveTheme: true,
        shippingValid: true,
        paymentsReal: true,
        hostnameCount: 1,
      }),
      state({ skipped: ['logo', 'policies', 'email', 'domain', 'preview'], manualDone: ['golive'] }),
    );
    expect(status('logo', withSkip)).toBe('skipped');
    expect(withSkip.complete).toBe(true);
  });

  it('shows the guide only to an owner or operator while it is open', () => {
    const progress = computeProgress(facts(), state());
    expect(showsGuide('owner', state(), progress)).toBe(true);
    expect(showsGuide('platform', state(), progress)).toBe(true);
    expect(showsGuide('staff', state(), progress)).toBe(false);
    expect(showsGuide('owner', state({ hidden: true }), progress)).toBe(false);
    const finished = computeProgress(facts(), state(), []);
    expect(showsGuide('owner', state(), finished)).toBe(false);
  });

  it('treats malformed guide JSON as empty lists', () => {
    expect(parseGuideState([{ key: 'onboarding_done', value: '{not json' }])).toEqual({
      hidden: false,
      manualDone: [],
      skipped: [],
    });
    expect(parseGuideState([{ key: 'onboarding_skipped', value: '{"logo":true}' }]).skipped).toEqual([]);
    expect(parseGuideState([{ key: 'onboarding_done', value: '["preview", 1, null]' }]).manualDone).toEqual(['preview']);
    expect(parseGuideState([{ key: 'onboarding_hidden', value: '1' }]).hidden).toBe(true);
    expect(parseGuideState(null)).toEqual({ hidden: false, manualDone: [], skipped: [] });
  });

  it('matches policy words and rejects an ordinary page title', () => {
    expect(matchesPolicyTerm('Shipping policy')).toBe(true);
    expect(matchesPolicyTerm('Returns')).toBe(true);
    expect(matchesPolicyTerm('Privacy')).toBe(true);
    expect(matchesPolicyTerm('Terms of service')).toBe(true);
    expect(matchesPolicyTerm('About us')).toBe(false);
  });
});
