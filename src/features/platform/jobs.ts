import type { KVNamespace } from '@cloudflare/workers-types';
import type { Job } from './provision.ts';

/**
 * Provisioning jobs live in PLATFORM_KV (a KV namespace costs no D1 slot): job:<id> holds the job, jobs:index the
 * newest ids first. A job is the resumable record of the create-a-store steps; the dashboard lists them and offers
 * "Resume" on a failed or blocked one. Jobs are never deleted by code.
 */
const INDEX = 'jobs:index';
const MAX_INDEX = 100;

export interface JobStore {
  save(job: Job): Promise<void>;
  get(id: string): Promise<Job | null>;
  list(limit?: number): Promise<Job[]>;
}

export function kvJobStore(kv: KVNamespace): JobStore {
  return {
    async save(job) {
      await kv.put(`job:${job.id}`, JSON.stringify(job));
      const ids = ((await kv.get(INDEX, 'json')) as string[] | null) ?? [];
      if (!ids.includes(job.id)) await kv.put(INDEX, JSON.stringify([job.id, ...ids].slice(0, MAX_INDEX)));
    },
    async get(id) {
      if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return null;
      return ((await kv.get(`job:${id}`, 'json')) as Job | null) ?? null;
    },
    async list(limit = 20) {
      const ids = (((await kv.get(INDEX, 'json')) as string[] | null) ?? []).slice(0, limit);
      const jobs = await Promise.all(ids.map((id) => kv.get(`job:${id}`, 'json') as Promise<Job | null>));
      return jobs.filter((j): j is Job => !!j);
    },
  };
}

/** In-memory store for tests. */
export function memoryJobStore(): JobStore {
  const jobs = new Map<string, Job>();
  return {
    async save(job) {
      jobs.set(job.id, structuredClone(job));
    },
    async get(id) {
      const j = jobs.get(id);
      return j ? structuredClone(j) : null;
    },
    async list(limit = 20) {
      return [...jobs.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit).map((j) => structuredClone(j));
    },
  };
}
