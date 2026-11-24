/** The site-type flip is refused until Business admin exists. This never writes tenants.site_type. */
export function siteTypeSwitchResult(targetType: unknown):
  | { ok: false; status: 400; error: string }
  | { ok: false; status: 501; code: 'BUSINESS_ADMIN_NOT_READY'; error: string } {
  if (targetType !== 'store' && targetType !== 'business') {
    return { ok: false, status: 400, error: 'targetType must be store or business.' };
  }
  return {
    ok: false,
    status: 501,
    code: 'BUSINESS_ADMIN_NOT_READY',
    error:
      'Business site mode is not enabled yet. Switching unlocks once Business themes and Leads, Bookings, Services, and Forms are live.',
  };
}
