import { test as base, expect, type APIRequestContext } from '@playwright/test';
import { writerStore } from './fixtures.mjs';
import { adminUrl, beginScope, endScope, sessionFor, type Store } from './helpers';

/**
 * One store per writer spec and Playwright project. The store is chosen from the spec file, so it has to be
 * test-scoped: a worker runs many spec files, and a worker-scoped fixture would hand the first file's store to the rest.
 * Minting the cookie is a local HMAC, so doing it per test is free. The api fixture records ids it creates and deletes
 * only those.
 */
export interface AdminApi {
  createPost(title: string, slug: string, opts?: { publish?: boolean; publishedAt?: string }): Promise<{ id: string; slug: string }>;
  createPage(title: string, slug: string): Promise<{ id: string; slug: string }>;
  createPopup(fields: Record<string, string>): Promise<{ id: string }>;
  saveFooter(fields?: Record<string, string>): Promise<void>;
  saveSeo(fields?: Record<string, string>): Promise<void>;
  track(kind: string, id: string): void;
}

const FOOTER_NETWORKS = ['facebook', 'instagram', 'tiktok', 'x', 'youtube', 'pinterest', 'linkedin', 'whatsapp', 'shopee', 'lazada'];

function specKey(file: string): string {
  const base = file.replaceAll('\\', '/').split('/').pop() ?? '';
  if (base.startsWith('isolation.spec.')) return 'isolation';
  const match = /^c([1-8])-/.exec(base);
  if (!match) throw new Error(`${base} is not a writer spec`);
  return `c${match[1]}`;
}

function isReset(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /ECONNRESET|ECONNREFUSED|EPIPE|socket hang up/i.test(message);
}

/** One short retry. The dev server no longer drops this socket; this only covers a reset already in flight. */
async function deleteTracked(
  post: (path: string, fields: Record<string, string>) => ReturnType<APIRequestContext['post']>,
  kind: string,
  id: string,
) {
  try {
    return await post(`/api/${kind}/${id}`, { _action: 'delete' });
  } catch (error) {
    if (!isReset(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 300));
    return post(`/api/${kind}/${id}`, { _action: 'delete' });
  }
}

function idFrom(location: string | undefined, prefix: string): string {
  const found = new RegExp(`${prefix}_[0-9a-z]{10}`).exec(location ?? '');
  if (!found) throw new Error(`no ${prefix} id in ${location ?? '(no Location header)'}`);
  return found[0];
}

export const test = base.extend<{ store: Store; adminState: ReturnType<typeof sessionFor>; api: AdminApi }>({
  store: async ({}, use, testInfo) => {
    const store = writerStore(specKey(testInfo.file), testInfo.project.name);
    if (!store) throw new Error(`no writer store for ${testInfo.file} on ${testInfo.project.name}`);
    beginScope({ store, project: testInfo.project.name, workerIndex: testInfo.workerIndex });
    try {
      await use(store);
    } finally {
      endScope();
    }
  },
  adminState: async ({ store }, use) => {
    await use(sessionFor(store));
  },
  storageState: async ({ adminState }, use) => {
    await use(adminState);
  },
  api: async ({ playwright, store, adminState }, use) => {
    const origin = new URL(store.origin).origin;
    const context: APIRequestContext = await playwright.request.newContext({
      storageState: adminState,
      extraHTTPHeaders: { origin },
    });
    const created: Array<{ kind: string; id: string }> = [];
    const seen = new Set<string>();
    const track = (kind: string, id: string) => {
      const key = `${kind}:${id}`;
      if (seen.has(key)) return;
      seen.add(key);
      created.push({ kind, id });
    };
    const post = async (path: string, fields: Record<string, string | string[]>) => {
      const body = new URLSearchParams();
      for (const [key, value] of Object.entries(fields)) {
        if (Array.isArray(value)) for (const item of value) body.append(key, item);
        else body.append(key, value);
      }
      return context.post(adminUrl(store, path), {
        headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
        data: body.toString(),
        maxRedirects: 0,
      });
    };

    const api: AdminApi = {
      track,
      async createPost(title, slug, opts = {}) {
        const createdRes = await post('/api/blog', { title, slug });
        if (createdRes.status() !== 303) throw new Error(`createPost returned ${createdRes.status()}`);
        const id = idFrom(createdRes.headers()['location'], 'post');
        track('blog', id);
        if (opts.publish) {
          const published = await post(`/api/blog/${id}`, {
            title,
            _op: 'publish',
            ...(opts.publishedAt ? { published_at: opts.publishedAt } : {}),
          });
          if (published.status() !== 303) throw new Error(`publish post returned ${published.status()}`);
        }
        return { id, slug };
      },
      async createPage(title, slug) {
        const createdRes = await post('/api/pages', { title, slug });
        if (createdRes.status() !== 303) throw new Error(`createPage returned ${createdRes.status()}`);
        const id = idFrom(createdRes.headers()['location'], 'page');
        track('pages', id);
        return { id, slug };
      },
      async createPopup(fields) {
        const createdRes = await post('/popups/new', fields);
        if (createdRes.status() !== 303) throw new Error(`createPopup returned ${createdRes.status()}`);
        const id = idFrom(createdRes.headers()['location'], 'pop');
        track('popups', id);
        return { id };
      },
      async saveFooter(fields = {}) {
        const socials = Object.fromEntries(FOOTER_NETWORKS.map((id) => [`social_${id}`, fields[`social_${id}`] ?? '']));
        const saved = await post('/footer', {
          social_network: FOOTER_NETWORKS,
          ...socials,
          about: fields.about ?? '',
          email: fields.email ?? '',
          phone: fields.phone ?? '',
          address: fields.address ?? '',
          copyright: fields.copyright ?? '',
        });
        if (saved.status() !== 303) throw new Error(`saveFooter returned ${saved.status()}`);
      },
      async saveSeo(fields = {}) {
        const saved = await post('/seo', {
          indexing: fields.indexing ?? '1',
          home_title: fields.home_title ?? '',
          home_description: fields.home_description ?? '',
          title_format: fields.title_format ?? '',
          share_image: fields.share_image ?? '',
          favicon: fields.favicon ?? '',
        });
        if (saved.status() !== 303) throw new Error(`saveSeo returned ${saved.status()}`);
      },
    };

    await use(api);
    for (const row of created.reverse()) {
      const res = await deleteTracked(post, row.kind, row.id);
      if (res.status() !== 303 && res.status() !== 404) {
        throw new Error(`teardown ${row.kind}/${row.id} returned ${res.status()}`);
      }
    }
    await context.dispose();
  },
});

export { expect };
