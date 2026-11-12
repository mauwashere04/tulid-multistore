import { describe, expect, it } from 'vitest';
import { memberMaySeeStore, storeFieldsForActor } from './memberCreate';

const input = {
  slug: 'North',
  storeName: 'North Store',
  ownerEmail: 'someone-else@example.com',
  currency: 'php',
  hostname: 'evil.example',
  themeId: 'essentials',
};

describe('create-store permission', () => {
  it('forces a member to own the store and derives the hostname from the slug', () => {
    const fields = storeFieldsForActor({ email: 'Mau@Shop.test', role: 'member' }, input);
    expect(fields.ownerEmail).toBe('mau@shop.test');
    expect(fields.hostname).toBe('north.storepier.app');
    expect(fields.slug).toBe('north');
  });

  it('leaves an operator form unchanged', () => {
    const fields = storeFieldsForActor({ email: 'ops@tulid.test', role: 'platform' }, input);
    expect(fields).toEqual(input);
  });

  it('hides stores a member does not own', () => {
    const member = { email: 'mau@shop.test', role: 'member' as const };
    expect(memberMaySeeStore(member, 'mau@shop.test')).toBe(true);
    expect(memberMaySeeStore(member, 'other@shop.test')).toBe(false);
    expect(memberMaySeeStore(member, null)).toBe(false);
    expect(memberMaySeeStore({ email: 'ops@tulid.test', role: 'platform' }, 'other@shop.test')).toBe(true);
  });
});