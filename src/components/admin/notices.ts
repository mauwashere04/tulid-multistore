/** Plain sentences for admin ?error= and ?notice= codes. Never echo a raw provider string. */
const ERRORS: Record<string, string> = {
  'not-fulfilled': "Couldn't mark this order as fulfilled. Refresh and try again.",
  receipt: "That receipt couldn't be read. Upload a PNG, JPG or WebP under 5 MB.",
  missing: 'That transfer could not be found.',
  already: 'That transfer was already paid.',
  duplicate: 'That was already recorded.',
  qr: 'The QR image must be a JPEG, PNG or WebP under 2 MB.',
  proof: 'The proof must be a JPEG, PNG, WebP or PDF under 5 MB.',
};

const NOTICES: Record<string, string> = {
  fulfilled: 'Order marked as fulfilled.',
  unfulfilled: 'Order marked as unfulfilled.',
  already: 'That transfer was already paid.',
  paid: 'Order marked as paid.',
  saved: 'Saved.',
};

export function adminErrorMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  // A theme-editor rejection is already a sentence. Show it as written.
  if (code.includes('was not valid')) return code;
  return ERRORS[code] ?? 'Something went wrong. Refresh and try again.';
}

export function adminNoticeMessage(code: string | null | undefined): string | null {
  if (!code) return null;
  return NOTICES[code] ?? null;
}
