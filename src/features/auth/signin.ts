import { SIGNIN_COPY, SIGNIN_HEADERS, neutralDocument, signInFormBody, sentBody } from './signinPages.ts';

/**
 * The sign-in request, as one function with its collaborators passed in (so it is unit-tested without Workers bindings).
 *
 * THE RULE: the visitor is told the same thing, in the same time, whether or not the address belongs to an account.
 *
 *   - There is no password here, so there is no hash to compare. What an existing account costs is: find it, check the
 *     one-link-a-minute cooldown, sign a token and write its row. An unknown address does `pad()` instead, which does the
 *     same kinds of work (an HMAC, a database read, a database write), so the response time does not say which it was.
 *   - Sending the email is the slow, variable part (a network call to a provider). It is handed to `defer()` (waitUntil in
 *     the Worker) and never awaited before the response, for existing accounts alike.
 *   - The result carries no information about accounts. It is `sent`, or `bad-email` for an address that is not an address
 *     (decided from the text alone).
 */
export interface SignInDeps<Account> {
  /** The accounts this address can sign in to: none, one store's, or several. Active accounts only. */
  findAccounts(email: string): Promise<Account[]>;
  /** A link was issued for this account in the last minute (cooldown against email bombing). */
  recentLink(account: Account, email: string): Promise<boolean>;
  /** Sign and record a link for the account. */
  issue(account: Account, email: string): Promise<{ token: string }>;
  /** Email the link. Runs after the response. */
  deliver(account: Account, email: string, token: string): Promise<unknown>;
  /** The cost of issuing, spent without an account: used for an unknown address and for a cooled-down one. */
  pad(): Promise<void>;
  /** Run work after the response; failures are logged, never shown. */
  defer(work: Promise<unknown>): void;
}

export type SignInOutcome = 'sent' | 'bad-email';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normalizeAddress = (raw: string): string => raw.trim().toLowerCase();
export const looksLikeEmail = (email: string): boolean => EMAIL.test(email) && email.length <= 254;

export async function requestSignInLinks<Account>(rawEmail: string, deps: SignInDeps<Account>): Promise<SignInOutcome> {
  const email = normalizeAddress(rawEmail);
  if (!looksLikeEmail(email)) return 'bad-email';

  const accounts = await deps.findAccounts(email);
  if (accounts.length === 0) {
    await deps.pad();
    return 'sent';
  }
  for (const account of accounts) {
    if (await deps.recentLink(account, email)) {
      await deps.pad();
      continue;
    }
    const { token } = await deps.issue(account, email);
    deps.defer(
      Promise.resolve(deps.deliver(account, email, token)).catch((error) => {
        console.error(JSON.stringify({ event: 'signin_delivery_failed', message: error instanceof Error ? error.message : String(error) }));
      }),
    );
  }
  return 'sent';
}

/** Minutes a sign-in link works, as the page says it (LOGIN_LINK_TTL is 15 minutes). */
export const LOGIN_LINK_MINUTES = 15;

export interface SignInReply {
  status: number;
  headers: Record<string, string>;
  html: string;
}

/**
 * The reply to a POST to the platform host's /app/login: ONE status, ONE body shape, for every address that looks like an
 * address. The page names no store (there is no store at this point, and none is revealed). `action` is the public sign-in
 * path the form posts back to.
 */
export async function platformSignInReply<Account>(
  rawEmail: string,
  deps: SignInDeps<Account>,
  action: string,
): Promise<SignInReply> {
  const outcome = await requestSignInLinks(rawEmail, deps);
  const html =
    outcome === 'sent'
      ? neutralDocument('Sign in', sentBody('Sign in', LOGIN_LINK_MINUTES))
      : neutralDocument('Sign in', signInFormBody({ action, heading: 'Sign in', label: 'Email', error: SIGNIN_COPY.badEmail }));
  return { status: 200, headers: { ...SIGNIN_HEADERS }, html };
}

/** The form a visitor gets from a GET. Identical for everyone. */
export function platformSignInForm(action: string): SignInReply {
  return {
    status: 200,
    headers: { ...SIGNIN_HEADERS },
    html: neutralDocument('Sign in', signInFormBody({ action, heading: 'Sign in', label: 'Email' })),
  };
}
