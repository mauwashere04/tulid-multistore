import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { adminPath } from '../config/addressing';
import { issueLink, isValidEmail } from '../features/auth/links';
import { isRole } from '../features/auth/roles';
import { tenantDb } from '../features/tenant/context';
import { isLoopbackHost } from '../features/tenant/registry';

export const prerender = false;

// DEV-ONLY test fixtures for tools/auth-check.mjs. Same guard as /api/dev-bench and /api/dev-links: answers only
// when BENCH_ENABLED=1 (gitignored .dev.vars) AND the host is loopback or *.localhost; otherwise a plain 404.
// The checks drive the database through the Worker because writing the local SQLite files from another process
// makes `wrangler dev` reload and drop requests.
//   POST /api/dev-auth  action=reset                    empty admin_users, auth_tokens, admin_audit for this store
//   POST /api/dev-auth  action=legacy                   plant a retired admin_password_hash + the reset flag
//   POST /api/dev-auth  action=invite&email=&role=      issue an invite, return its link
export const POST: APIRoute = async ({ request, url }) => {
  const flag = (env as unknown as Record<string, unknown>).BENCH_ENABLED;
  if (flag !== '1' || !isLoopbackHost(url.hostname)) return new Response('Not found', { status: 404 });
  const form = await request.formData();
  const action = String(form.get('action') ?? '');
  const db = tenantDb();

  if (action === 'reset') {
    await db.batch([
      db.prepare('DELETE FROM admin_users WHERE tenant_id = :tenant'),
      db.prepare('DELETE FROM auth_tokens WHERE tenant_id = :tenant'),
      db.prepare('DELETE FROM admin_audit WHERE tenant_id = :tenant'),
      db.prepare("DELETE FROM settings WHERE tenant_id = :tenant AND key IN ('admin_password_hash', 'admin_legacy_reset', 'platform_credential_version')"),
    ]);
    return Response.json({ ok: true });
  }
  if (action === 'legacy') {
    await db.batch([
      db.prepare("INSERT OR REPLACE INTO settings (tenant_id, key, value) VALUES (:tenant, 'admin_password_hash', 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=')"),
      db.prepare("INSERT OR REPLACE INTO settings (tenant_id, key, value) VALUES (:tenant, 'admin_legacy_reset', '1')"),
    ]);
    return Response.json({ ok: true });
  }
  if (action === 'invite') {
    const email = String(form.get('email') ?? '');
    const role = String(form.get('role') ?? 'owner');
    if (!isValidEmail(email) || !isRole(role)) return new Response('Bad email or role', { status: 400 });
    const link = await issueLink({ kind: 'invite', email, role, issuedBy: 'dev-auth' });
    return Response.json({ url: `${url.origin}${adminPath('/verify')}?token=${encodeURIComponent(link.token)}` });
  }
  return new Response('Unknown action', { status: 400 });
};
