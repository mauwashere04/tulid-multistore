// One local-dev account list. The seed, the sign-in hint, Fill in, and e2e all read this file.
// The password is not a common password. Nothing here is rendered unless the page is a dev build.

export const DEV_PASSWORD = 'local-dev-password-1';
export const DEV_OPERATOR_EMAIL = 'operator@tulid.test';

/** Sample stores from tools/sample-tenants.json. Their Fill-in owner is owner@<slug>.test. */
export const DEV_STORE_SLUGS = ['alpha', 'beta', 'gamma'];

export function devOwnerEmail(slug) {
  return `owner@${String(slug).trim().toLowerCase()}.test`;
}

export function devAccounts() {
  return [
    { kind: 'operator', email: DEV_OPERATOR_EMAIL, password: DEV_PASSWORD },
    ...DEV_STORE_SLUGS.map((slug) => ({ kind: 'owner', slug, email: devOwnerEmail(slug), password: DEV_PASSWORD })),
  ];
}

/** The credentials Fill in writes. `email` is the address the sign-in screen already chose. */
export function devHintAccount(email) {
  const addr = String(email || DEV_OPERATOR_EMAIL).trim().toLowerCase();
  return { email: addr, password: DEV_PASSWORD };
}
