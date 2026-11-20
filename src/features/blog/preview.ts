import { parsePublicId } from '../ids/publicId.ts';
import { can, type Role } from '../auth/roles.ts';

/**
 * `?preview_post=<id>`: the post_ id the request may preview, or null.
 *
 * Only a signed-in admin of THIS store whose role may edit the catalog gets one (`admin` is what resolveAdmin returned for
 * this host's session cookie, so another store's admin has none here). Everyone else, and a malformed id, gets null and the
 * parameter is ignored: the visitor then sees the public post or a 404, and the response gives nothing away. Kept apart
 * from the rendering helpers so the middleware imports nothing heavy.
 */
export function postPreviewId(param: string | null | undefined, admin: { role: Role } | null | undefined): string | null {
  const id = parsePublicId(param, 'post');
  if (!id || !admin || !can(admin.role, 'catalog')) return null;
  return id;
}
