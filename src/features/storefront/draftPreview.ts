import { parsePublicId } from '../ids/publicId';
import { can, type Role } from '../auth/roles';

/**
 * Draft page and post preview lives at /app/preview/page/<id> and /app/preview/post/<id>.
 * Those paths are inside /app, so the admin session cookie (Path=/app) is sent. The id is this store's
 * public id; the route then loads that row from the current store only.
 */
export type DraftKind = 'page' | 'post';

export function draftPreviewRoute(pathname: string): { kind: DraftKind; id: string } | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  const match = /^\/app\/preview\/(page|post)\/([^/]+)$/.exec(path);
  if (!match) return null;
  let id = match[2] ?? '';
  try {
    id = decodeURIComponent(id);
  } catch {
    return null;
  }
  return { kind: match[1] as DraftKind, id };
}

/**
 * The public id this admin may preview, or null.
 * A missing session, a role that cannot edit the catalog (staff), or a malformed id is null: the route answers 404.
 * This does not look up the row. Another store's database will not contain this id, so their admin gets 404 too.
 */
export function draftPreviewId(
  param: string | null | undefined,
  kind: DraftKind,
  admin: { role: Role } | null | undefined,
): string | null {
  const id = parsePublicId(param, kind);
  if (!id || !admin || !can(admin.role, 'catalog')) return null;
  return id;
}

/**
 * The one draft-preview access check, used by the middleware and both preview pages.
 * The Cookie header must carry admin_session, the role must be allowed to edit the catalog, and the id must match
 * the kind. Anything else is null, and the caller answers 404. This does not look up the row.
 */
export function draftPreviewAccess(
  cookieHeader: string | null | undefined,
  param: string | null | undefined,
  kind: DraftKind,
  admin: { role: Role } | null | undefined,
): string | null {
  const hasSession = (cookieHeader ?? '')
    .split(';')
    .some((part) => part.trim().startsWith('admin_session='));
  if (!hasSession) return null;
  return draftPreviewId(param, kind, admin);
}
