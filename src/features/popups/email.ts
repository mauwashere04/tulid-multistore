/** Email addresses for newsletter sign-ups. Pure. */

export const EMAIL_MAX_LENGTH = 254;

// The address shape browsers accept for <input type="email"> (HTML Standard), with a dot required in the domain: a
// shopper typing "me@shop" has made a typo, not given a mailbox on a local network.
const EMAIL =
  /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** The form an address is stored and compared in: trimmed and lower-case. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** `email` must already be normalized (normalizeEmail). */
export function isValidEmail(email: string): boolean {
  if (email.length === 0 || email.length > EMAIL_MAX_LENGTH || !EMAIL.test(email)) return false;
  const local = email.slice(0, email.indexOf('@'));
  return local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..');
}
