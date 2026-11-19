import type { APIRoute } from 'astro';
import { tenantDb } from '../../../../features/tenant/context';
import { audit } from '../../../../features/auth/audit';
import { adminPath } from '../../../../config/addressing';
import { parsePublicId } from '../../../../features/ids/publicId';
import { purgeCacheTags } from '../../../../features/cache/purge';
import { CACHE_TAG } from '../../../../features/cache/tags';
import { deletePopup, duplicatePopup, getPopupByPublicId, movePopup, setPopupEnabled } from '../../../../features/popups/db';
import { setFlash } from '../../../../features/popups/adminForm';
import { MAX_POPUPS } from '../../../../features/popups/popup';

export const prerender = false;

/**
 * POST /app/api/popups/<pop_id>: the list page's per-popup buttons. `_action` is one of
 * toggle | duplicate | delete | up | down. Post/Redirect/Get back to the list with a one-line message.
 * The id is the `pop_` public ID, looked up in THIS store only (tenantDb), so another store's id is a 404.
 */
export const POST: APIRoute = async ({ request, params, cookies, locals, redirect }) => {
  const db = tenantDb();
  const publicId = parsePublicId(params.id, 'popup');
  const popup = publicId ? await getPopupByPublicId(db, publicId) : null;
  if (!publicId || !popup) return new Response('Not found', { status: 404 });

  const form = await request.formData();
  const action = String(form.get('_action') ?? '');

  switch (action) {
    case 'toggle': {
      const enabled = String(form.get('enabled')) === '1';
      await setPopupEnabled(db, publicId, enabled);
      setFlash(cookies, enabled ? 'Popup switched on.' : 'Popup switched off.');
      break;
    }
    case 'duplicate': {
      const copy = await duplicatePopup(db, publicId);
      if (copy.ok) setFlash(cookies, 'Popup duplicated. The copy is switched off.');
      else setFlash(cookies, `You can have at most ${MAX_POPUPS} popups. Delete one to add another.`, 'error');
      break;
    }
    case 'delete': {
      await deletePopup(db, publicId);
      setFlash(cookies, 'Popup and its sign-ups deleted.');
      break;
    }
    case 'up':
    case 'down': {
      await movePopup(db, publicId, action);
      break;
    }
    default:
      return new Response('Unknown action', { status: 400 });
  }

  // Never the content: the trail records that popups changed, not what they said.
  await audit(locals.admin, 'settings_changed', `popup:${action}`, undefined, request);
  // Public pages are cached; purge the shell so the change shows without waiting out the TTL.
  await purgeCacheTags([CACHE_TAG.shell, CACHE_TAG.catalog]);
  return redirect(adminPath('/popups'), 303);
};
