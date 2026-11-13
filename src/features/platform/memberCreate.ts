/**
 * Who may create a store.
 * Operators keep the full form. A signed-up member becomes the owner, and the
 * hostname is derived from the slug so they cannot point a store at an arbitrary host.
 */

export interface CreateStoreFields {
  slug: string;
  storeName: string;
  ownerEmail: string;
  currency: string;
  hostname: string;
  themeId: string;
}

export interface CreateActor {
  email: string;
  role: 'platform' | 'member';
}

export function storeFieldsForActor(actor: CreateActor, input: CreateStoreFields): CreateStoreFields {
  if (actor.role === 'platform') return input;
  const slug = input.slug.trim().toLowerCase();
  return {
    ...input,
    slug,
    ownerEmail: actor.email.trim().toLowerCase(),
    hostname: `${slug}.storepier.app`,
  };
}

/** Jobs a member is allowed to see: only the ones whose owner email is theirs. */
export function jobsForActor<T extends { input: { ownerEmail: string } }>(actor: CreateActor, jobs: T[]): T[] {
  if (actor.role === 'platform') return jobs;
  const email = actor.email.trim().toLowerCase();
  return jobs.filter((job) => job.input.ownerEmail.trim().toLowerCase() === email);
}

/** Members only see stores they own. The registry has no owner column, so a member list starts empty until a job records them. */
export function memberMaySeeStore(actor: CreateActor, ownerEmail: string | null): boolean {
  if (actor.role === 'platform') return true;
  return !!ownerEmail && ownerEmail.trim().toLowerCase() === actor.email.trim().toLowerCase();
}
