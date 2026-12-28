import type { APIRoute } from 'astro';
import { adminPath } from '../../../config/addressing';

export const prerender = false;

// Settings › Shipping lives at /app/shipping (the Settings sub-nav links there). /app/settings/shipping is the address
// merchants guess from that sub-nav, so it answers with a redirect instead of a 404. Temporary (302), so a real
// settings page could take this path later without browsers having cached the move. The admin gate and the
// 'settings' capability cover /app/settings/* before this runs, exactly as they cover /app/shipping.
export const GET: APIRoute = ({ url, redirect }) => redirect(`${adminPath('/shipping')}${url.search}`, 302);
