/**
 * POST actions for the platform tools pages. Each sub-page posts to itself with the same action names
 * the single tools page used. Unknown actions still error.
 */
import { env } from 'cloudflare:workers';
import type { ImportRowError } from '../import/shopifyCsv';
import { retryImportJob, startImportJob } from '../import/jobs';
import { runShopifyBlogImport, runShopifyBlogJsonImport, type ShopifyBlogRunResult } from '../import/shopifyBlogRunner';
import { parseShopifyCsv } from '../import/shopifyCsv';
import { CSV_ERROR, ORIGIN_ERROR, runShopifyImport, shopifyOriginAllowed, type ShopifyRunResult } from '../import/shopifyRunner';
import { countRedirects, parseRedirectLines, replaceRedirects, type RedirectLineError } from '../redirects/redirects';
import { tenantStoragePrefix } from '../storage';
import { createR2Storage } from '../storage/r2';
import { tenantDb } from '../tenant/context';
import { DEFAULT_SHARD } from '../tenant/registry';
import { resendOwnerInvite, resumeJob, revokeInvite, type StoreRow } from './actions';
import type { InviteMailResult } from './inviteMail.ts';

export interface ToolsState {
  notice: string;
  error: string;
  inviteUrl: string;
  inviteMail: InviteMailResult | '';
  inviteEmail: string;
  importSlug: string;
  importOrigin: string;
  importCsv: string;
  importResult: Extract<ShopifyRunResult, { ok: true }> | null;
  importRowErrors: ImportRowError[];
  blogSlug: string;
  blogOrigin: string;
  blogHandle: string;
  blogJson: string;
  blogResult: Extract<ShopifyBlogRunResult, { ok: true }> | null;
  redirectSlug: string;
  redirectLines: string;
  redirectResult: { rows: number; current: number } | null;
  redirectErrors: RedirectLineError[];
  importJobId: string;
  blogJobId: string;
  importAlready: boolean;
}

/** The Continue cursor posted by an import form: a non-negative integer, else 0. */
export function startFrom(value: string): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** Mid-import notice for a chunked apply; null once the import is finished. */
export function continueNotice(result: { range: { from: number; to: number; total: number }; next: number | null }): string | null {
  if (result.next === null) return null;
  return `Imported ${result.range.from + 1}-${result.range.to} of ${result.range.total}. Press Continue to import the rest.`;
}

export function emptyToolsState(): ToolsState {
  return {
    notice: '',
    error: '',
    inviteUrl: '',
    inviteMail: '',
    inviteEmail: '',
    importSlug: '',
    importOrigin: '',
    importCsv: '',
    importResult: null,
    importRowErrors: [],
    blogSlug: '',
    blogOrigin: '',
    blogHandle: 'guides',
    blogJson: '',
    blogResult: null,
    redirectSlug: '',
    redirectLines: '',
    redirectResult: null,
    redirectErrors: [],
    importJobId: '',
    blogJobId: '',
    importAlready: false,
  };
}

export async function runToolsPost(request: Request, operator: string, stores: StoreRow[]): Promise<ToolsState> {
  const state = emptyToolsState();
  if (request.method !== 'POST') return state;
  const form = await request.formData();
  const action = String(form.get('action') ?? '');
  const str = (k: string) => String(form.get(k) ?? '').trim();
  if (action === 'resume' || action === 'acknowledge') {
    const res = await resumeJob(str('job_id'), operator, action === 'acknowledge');
    if ('error' in res) state.error = res.error;
    else state.notice = res.job.status === 'done' ? `Store ${res.job.input.slug} created.` : `Job ${res.job.id} is ${res.job.status}.`;
  } else if (action === 'resend_invite') {
    const email = str('email');
    const res = await resendOwnerInvite(str('slug'), email, operator, request);
    if ('error' in res) state.error = res.error;
    else {
      state.inviteUrl = res.url;
      state.inviteMail = res.mailed;
      state.inviteEmail = email;
      state.notice = `Owner invitation for ${email} issued (expires ${res.expiresAt} UTC). The previous pending invitation for that address was revoked.`;
    }
  } else if (action === 'revoke_invite') {
    const res = await revokeInvite(str('slug'), str('nonce'), operator, request);
    if (res.ok) state.notice = 'Invitation revoked.';
    else state.error = res.error ?? 'Could not revoke.';
  } else if (action === 'retry_import_job') {
    const res = await retryImportJob(str('job_id'));
    if ('error' in res) state.error = res.error;
    else {
      state.importJobId = res.job.kind === 'products' ? res.job.id : '';
      state.blogJobId = res.job.kind === 'posts' ? res.job.id : '';
      state.notice = 'Import resumed.';
    }
  } else if (action === 'dry_run_import' || action === 'apply_import' || action === 'continue_import') {
    state.importSlug = str('slug');
    state.importOrigin = str('origin');
    state.importCsv = String(form.get('csv') ?? '');
    const store = stores.find((s) => s.slug === state.importSlug && s.served);
    if (!store) state.error = 'Unknown store.';
    else if (action === 'apply_import' && env.IMPORT_QUEUE) {
      const origin = shopifyOriginAllowed(state.importOrigin);
      const parsed = origin ? parseShopifyCsv(state.importCsv) : null;
      if (!origin) state.error = ORIGIN_ERROR;
      else if (!parsed || !parsed.ok) {
        state.error = CSV_ERROR;
        state.importRowErrors = parsed && !parsed.ok ? parsed.errors : [];
      } else {
        const started = await startImportJob({
          kind: 'products',
          tenantId: store.slug,
          origin: state.importOrigin,
          blogHandle: null,
          csv: state.importCsv,
        });
        if ('queueUnavailable' in started) {
          const res = await runShopifyImport({
            db: tenantDb({ id: store.slug, shard: DEFAULT_SHARD }),
            storage: createR2Storage(env.BUCKET, tenantStoragePrefix(store.slug)),
            fetch: (url, init) => fetch(url, init),
            origin: state.importOrigin,
            csv: state.importCsv,
            dryRun: false,
            start: 0,
          });
          if (!res.ok) {
            state.error = res.error;
            state.importRowErrors = res.rowErrors;
          } else {
            state.importResult = res;
            state.notice = continueNotice(res) ?? `Import into ${store.slug} finished.`;
          }
        } else {
          state.importJobId = started.job.id;
          state.importAlready = started.alreadyRunning;
          if (started.alreadyRunning) state.notice = `An import for ${store.slug} is already running.`;
        }
      }
    } else {
      const dryRun = action === 'dry_run_import';
      const res = await runShopifyImport({
        db: tenantDb({ id: store.slug, shard: DEFAULT_SHARD }),
        storage: createR2Storage(env.BUCKET, tenantStoragePrefix(store.slug)),
        fetch: (url, init) => fetch(url, init),
        origin: state.importOrigin,
        csv: state.importCsv,
        dryRun,
        start: action === 'continue_import' ? startFrom(str('start')) : 0,
      });
      if (!res.ok) {
        state.error = res.error;
        state.importRowErrors = res.rowErrors;
      } else {
        state.importResult = res;
        state.notice =
          !res.dryRun && res.next !== null && res.range.to === res.range.from
            ? `Created ${res.counts.categoriesCreated} categories so far. Press Continue to import the rest.`
            : (continueNotice(res) ??
              (res.dryRun ? `Dry run for ${store.slug} finished. Nothing was written.` : `Import into ${store.slug} finished.`));
      }
    }
  } else if (action === 'dry_run_blog_import' || action === 'apply_blog_import' || action === 'continue_blog_import') {
    state.blogSlug = str('slug');
    state.blogOrigin = str('origin');
    state.blogHandle = str('blog') || 'guides';
    const store = stores.find((s) => s.slug === state.blogSlug && s.served);
    if (!store) state.error = 'Unknown store.';
    else if (action === 'apply_blog_import' && env.IMPORT_QUEUE) {
      if (!shopifyOriginAllowed(state.blogOrigin)) state.error = ORIGIN_ERROR;
      else {
        const started = await startImportJob({
          kind: 'posts',
          tenantId: store.slug,
          origin: state.blogOrigin,
          blogHandle: state.blogHandle,
          csv: '',
        });
        if ('queueUnavailable' in started) {
          const res = await runShopifyBlogImport({
            db: tenantDb({ id: store.slug, shard: DEFAULT_SHARD }),
            storage: createR2Storage(env.BUCKET, tenantStoragePrefix(store.slug)),
            fetch: (url, init) => fetch(url, init),
            origin: state.blogOrigin,
            blog: state.blogHandle,
            dryRun: false,
            start: 0,
          });
          if (!res.ok) state.error = res.error;
          else {
            state.blogResult = res;
            state.notice = continueNotice(res) ?? `Blog import into ${store.slug} finished.`;
          }
        } else {
          state.blogJobId = started.job.id;
          state.importAlready = started.alreadyRunning;
          if (started.alreadyRunning) state.notice = `An import for ${store.slug} is already running.`;
        }
      }
    } else {
      const dryRun = action === 'dry_run_blog_import';
      const res = await runShopifyBlogImport({
        db: tenantDb({ id: store.slug, shard: DEFAULT_SHARD }),
        storage: createR2Storage(env.BUCKET, tenantStoragePrefix(store.slug)),
        fetch: (url, init) => fetch(url, init),
        origin: state.blogOrigin,
        blog: state.blogHandle,
        dryRun,
        start: action === 'continue_blog_import' ? startFrom(str('start')) : 0,
      });
      if (!res.ok) state.error = res.error;
      else {
        state.blogResult = res;
        state.notice =
          continueNotice(res) ??
          (res.dryRun ? `Blog dry run for ${store.slug} finished. Nothing was written.` : `Blog import into ${store.slug} finished.`);
      }
    }
  } else if (action === 'dry_run_blog_json' || action === 'apply_blog_json' || action === 'continue_blog_json') {
    state.blogSlug = str('slug');
    state.blogJson = String(form.get('json') ?? '');
    const store = stores.find((s) => s.slug === state.blogSlug && s.served);
    if (!store) state.error = 'Unknown store.';
    else {
      const dryRun = action === 'dry_run_blog_json';
      const res = await runShopifyBlogJsonImport({
        db: tenantDb({ id: store.slug, shard: DEFAULT_SHARD }),
        storage: createR2Storage(env.BUCKET, tenantStoragePrefix(store.slug)),
        fetch: (url, init) => fetch(url, init),
        json: state.blogJson,
        dryRun,
        start: action === 'continue_blog_json' ? startFrom(str('start')) : 0,
      });
      if (!res.ok) state.error = res.error;
      else {
        state.blogResult = res;
        state.notice =
          continueNotice(res) ??
          (res.dryRun ? `Blog JSON dry run for ${store.slug} finished. Nothing was written.` : `Blog JSON import into ${store.slug} finished.`);
      }
    }
  } else if (action === 'dry_run_redirects' || action === 'apply_redirects') {
    state.redirectSlug = str('slug');
    state.redirectLines = String(form.get('lines') ?? '');
    const store = stores.find((s) => s.slug === state.redirectSlug && s.served);
    if (!store) state.error = 'Unknown store.';
    else {
      const db = tenantDb({ id: store.slug, shard: DEFAULT_SHARD });
      const parsed = parseRedirectLines(state.redirectLines);
      state.redirectErrors = parsed.errors;
      if (action === 'dry_run_redirects') {
        state.redirectResult = { rows: parsed.rows.length, current: await countRedirects(db) };
        state.notice = `Redirects dry run for ${store.slug} finished. Nothing was written.`;
      } else if (parsed.errors.length > 0) {
        state.error = 'Nothing was saved. Fix the lines below and try again.';
      } else {
        await replaceRedirects(db, parsed.rows);
        state.redirectResult = { rows: parsed.rows.length, current: await countRedirects(db) };
        state.notice = `Saved ${parsed.rows.length} redirects.`;
      }
    }
  } else {
    state.error = 'Unknown action.';
  }
  return state;
}
