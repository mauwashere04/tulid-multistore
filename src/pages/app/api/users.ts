import type { APIRoute } from 'astro';
import { tenantDb } from '../../../features/tenant/context';
import { audit } from '../../../features/auth/audit';
import { deliverAdminLink } from '../../../features/auth/delivery';
import { isValidEmail, issueLink, normalizeEmail, revokeLink } from '../../../features/auth/links';
import { isRole, type Role } from '../../../features/auth/roles';
import { adminPath } from '../../../config/addressing';
import {
  bumpCredentialVersion,
  countActiveOwners,
  getUserById,
  updateUser,
} from '../../../features/auth/users';

export const prerender = false;

// POST /app/api/users: manage who can sign in to this store. The gate admits owner and platform only
// (capability 'users'). Owners manage staff; changing someone's role, or inviting an owner, is platform-only.
// Every action is audited.
export const POST: APIRoute = async ({ request, locals, url, redirect }) => {
  const actor = locals.admin!;
  const form = await request.formData();
  const action = String(form.get('_action') ?? '');
  const back = (msg?: string, ok = false) =>
    redirect(`${adminPath('/users')}?${ok ? 'notice' : 'error'}=${encodeURIComponent(msg ?? '')}`, 303);

  // ── invite ────────────────────────────────────────────────────────────────────────────────────────────────
  if (action === 'invite') {
    const email = normalizeEmail(String(form.get('email') ?? ''));
    const role = String(form.get('role') ?? 'staff');
    if (!isValidEmail(email)) return back('Enter a valid email address.');
    if (!isRole(role) || role === 'platform') return back('Choose owner or staff.');
    if (role === 'owner' && actor.role !== 'platform') return back('Only the platform administrator can invite an owner.');
    const link = await issueLink({ kind: 'invite', email, role, issuedBy: actor.email });
    const result = await deliverAdminLink({ email, token: link.token, kind: 'invite', origin: url.origin });
    await audit(actor, 'invite_issued', email, { role, delivery: result }, request);
    return back(
      result === 'undeliverable'
        ? `Invitation created for ${email}, but this store has no email provider configured, so it could not be sent.`
        : `Invitation sent to ${email}.`,
      true,
    );
  }

  if (action === 'revoke_invite') {
    const nonce = String(form.get('nonce') ?? '');
    if (actor.role !== 'platform') {
      const row = await tenantDb()
        .prepare("SELECT role FROM auth_tokens WHERE tenant_id = :tenant AND nonce = ?1 AND kind = 'invite'")
        .bind(nonce)
        .first<{ role: string | null }>();
      if (row?.role !== 'staff') return back('Owners can only revoke staff invitations.');
    }
    const ok = nonce ? await revokeLink(nonce) : false;
    if (ok) await audit(actor, 'invite_revoked', nonce, undefined, request);
    return back(ok ? 'Invitation revoked.' : 'That invitation is no longer pending.', ok);
  }

  // ── actions on an existing user ──────────────────────────────────────────────────────────────────────────
  const target = await getUserById(Number(form.get('user_id')));
  if (!target) return back('Unknown user.');
  // An owner manages staff only (and themself for sign-out); the platform operator manages anyone.
  if (actor.role === 'owner' && target.role !== 'staff' && target.id !== actor.id) {
    return back('Owners can only manage staff.');
  }

  if (action === 'revoke_sessions') {
    await bumpCredentialVersion(target.id);
    await audit(actor, 'sessions_revoked', target.email, undefined, request);
    return back(`${target.email} was signed out everywhere.`, true);
  }

  if (action === 'disable' || action === 'enable') {
    if (target.id === actor.id) return back("You can't change your own access.");
    if (action === 'disable' && target.role === 'owner' && (await countActiveOwners()) <= 1) {
      return back("That is the store's last active owner.");
    }
    await updateUser(target.id, { status: action === 'disable' ? 'disabled' : 'active' });
    await audit(actor, action === 'disable' ? 'user_disabled' : 'user_enabled', target.email, undefined, request);
    return back(`${target.email} ${action === 'disable' ? 'disabled' : 'enabled'}.`, true);
  }

  if (action === 'set_role') {
    if (actor.role !== 'platform') return back('Only the platform administrator can change roles.');
    const role = String(form.get('role') ?? '') as Role;
    if (!isRole(role) || role === 'platform') return back('Choose owner or staff.');
    if (target.role === 'owner' && role !== 'owner' && (await countActiveOwners()) <= 1) {
      return back("That is the store's last active owner.");
    }
    await updateUser(target.id, { role });
    await audit(actor, 'role_changed', target.email, { from: target.role, to: role }, request);
    return back(`${target.email} is now ${role}.`, true);
  }

  return back('Unknown action.');
};
