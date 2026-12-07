export type CheckKind = 'ok' | 'wrong_store' | 'not_storepier' | 'redirected' | 'unreachable' | 'http_error';

export interface CheckResult {
  kind: CheckKind;
  message: string;
  locationHost?: string;
  httpStatus?: number;
}

const USER_AGENT = 'Storepier-Domain-Check';

function locationHost(location: string, hostname: string): string {
  try {
    return new URL(location, `https://${hostname}`).hostname;
  } catch {
    return hostname;
  }
}

/**
 * Prove a developer-attached hostname reaches this Worker and this store.
 * Network and TLS failures stay one sentence: the raw error is not shown.
 */
export async function checkDeveloperDomain(
  hostname: string,
  expectedSlug: string,
  fetchFn: typeof fetch,
): Promise<CheckResult> {
  let response: Response;
  try {
    response = await fetchFn(`https://${hostname}/api/domain-check`, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
      headers: { 'user-agent': USER_AGENT, accept: 'application/json' },
    });
  } catch {
    return {
      kind: 'unreachable',
      message: 'Could not connect. Check the Cloudflare custom domain or route and that DNS has propagated.',
    };
  }
  if (response.status >= 300 && response.status < 400) {
    const host = locationHost(response.headers.get('location') ?? '', hostname);
    return { kind: 'redirected', message: `That domain redirects to ${host}.`, locationHost: host, httpStatus: response.status };
  }
  if (response.status !== 200) {
    return { kind: 'http_error', message: `That domain returned HTTP ${response.status}.`, httpStatus: response.status };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { kind: 'not_storepier', message: 'That address answered, but it is not StorePier.' };
  }
  const record = body && typeof body === 'object' ? (body as { storepier?: unknown; store?: unknown }) : {};
  if (record.storepier !== true || typeof record.store !== 'string') {
    return { kind: 'not_storepier', message: 'That address answered, but it is not StorePier.' };
  }
  if (record.store !== expectedSlug) {
    return { kind: 'wrong_store', message: 'That domain reaches a different store' };
  }
  return { kind: 'ok', message: 'That domain reaches this store.' };
}
