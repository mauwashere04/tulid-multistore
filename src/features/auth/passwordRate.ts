/**
 * Password failures, counted in KV per email and per IP. Five misses start a 15-minute cooldown.
 * Code sign-in does not read these keys, so a password cooldown never blocks a code.
 */
export const PASSWORD_FAILS = 5;
export const PASSWORD_COOLDOWN = 15 * 60;

export interface RateKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

const emailFail = (email: string) => `pwfail:e:${email}`;
const ipFail = (ip: string) => `pwfail:i:${ip}`;
const emailCool = (email: string) => `pwcool:e:${email}`;
const ipCool = (ip: string) => `pwcool:i:${ip}`;

export function passwordWaitSeconds(remaining: number): number {
  return Math.max(0, Math.ceil(remaining));
}

/** Seconds until this email or IP may try a password again. 0 means they may try now. */
export async function passwordCooldown(kv: RateKv, email: string, ip: string, nowSeconds: number): Promise<number> {
  const untilEmail = Number(await kv.get(emailCool(email))) || 0;
  const untilIp = Number(await kv.get(ipCool(ip))) || 0;
  return passwordWaitSeconds(Math.max(untilEmail, untilIp) - nowSeconds);
}

async function bump(kv: RateKv, failKey: string, coolKey: string, nowSeconds: number): Promise<number> {
  const count = Number(await kv.get(failKey)) || 0;
  const next = count + 1;
  if (next >= PASSWORD_FAILS) {
    const until = nowSeconds + PASSWORD_COOLDOWN;
    await kv.put(coolKey, String(until), { expirationTtl: PASSWORD_COOLDOWN });
    await kv.delete(failKey);
    return PASSWORD_COOLDOWN;
  }
  await kv.put(failKey, String(next), { expirationTtl: PASSWORD_COOLDOWN });
  return 0;
}

/** Record one miss. Returns the cooldown length if this miss started one, otherwise 0. */
export async function recordPasswordFailure(kv: RateKv, email: string, ip: string, nowSeconds: number): Promise<number> {
  const emailWait = await bump(kv, emailFail(email), emailCool(email), nowSeconds);
  const ipWait = await bump(kv, ipFail(ip), ipCool(ip), nowSeconds);
  return Math.max(emailWait, ipWait);
}

export async function clearPasswordFailures(kv: RateKv, email: string, ip: string): Promise<void> {
  await kv.delete(emailFail(email));
  await kv.delete(ipFail(ip));
  await kv.delete(emailCool(email));
  await kv.delete(ipCool(ip));
}

/** In-memory KV for unit tests and for a local Worker that has no PLATFORM_KV binding. */
export function memoryKv(): RateKv {
  const store = new Map<string, { value: string; expires: number }>();
  const now = () => Date.now() / 1000;
  return {
    async get(key) {
      const row = store.get(key);
      if (!row) return null;
      if (row.expires <= now()) {
        store.delete(key);
        return null;
      }
      return row.value;
    },
    async put(key, value, opts) {
      store.set(key, { value, expires: now() + (opts?.expirationTtl ?? PASSWORD_COOLDOWN) });
    },
    async delete(key) {
      store.delete(key);
    },
  };
}
