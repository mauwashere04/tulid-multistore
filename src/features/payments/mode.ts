/** The status a payment method card shows in Settings > Payments. A test-mode rail is never shown as Live. */
export interface RailMode {
  tone: 'ok' | 'wa';
  badge: 'Live' | 'Sandbox' | 'Not live';
  detail: string;
}

export function paypalRailMode(installed: boolean, env: string): RailMode {
  if (!installed) return { tone: 'wa', badge: 'Not live', detail: 'Add the client ID and secret to go live' };
  if (env === 'sandbox') return { tone: 'wa', badge: 'Sandbox', detail: 'Sandbox (test mode — no real charges)' };
  return { tone: 'ok', badge: 'Live', detail: 'Live (accepting real payments)' };
}

/** OpenNode's test API lives at dev-api.opennode.com; a blank URL means the live API. */
export function isOpenNodeSandboxUrl(apiUrl: string | null | undefined): boolean {
  return /dev-api|sandbox/i.test(apiUrl ?? '');
}

export function opennodeRailMode(installed: boolean, apiUrl: string | null | undefined): RailMode {
  if (!installed) return { tone: 'wa', badge: 'Not live', detail: 'Add the API key to go live' };
  if (isOpenNodeSandboxUrl(apiUrl)) return { tone: 'wa', badge: 'Sandbox', detail: 'Sandbox (test mode)' };
  return { tone: 'ok', badge: 'Live', detail: 'Live' };
}
