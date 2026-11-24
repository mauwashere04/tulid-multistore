import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { D1Database } from '@cloudflare/workers-types';
import { openPoolDb } from '../../../test/helpers/pool-db';
import { PlatformDb } from '../tenant/tenantDb';
import { BREVO_ENDPOINT } from './brevo';
import { EmailCapReachedError, sentToday } from './dailyCap';
import type { EmailMessage } from './provider';
import { createPlatformEmail, platformSender } from './platform';

let d1: D1Database;
let dispose: () => Promise<void>;
let platform: PlatformDb;

const fetchMock = vi.fn();
const ok = () => new Response(JSON.stringify({ messageId: '<id@brevo>' }), { status: 201 });

const message = (n: number): EmailMessage => ({
  to: `buyer${n}@example.com`,
  subject: `Code ${n}`,
  html: `<p>Code ${n}</p>`,
  text: `Code ${n}`,
});

const vars = { BREVO_API_KEY: 'test-api-key', BREVO_SENDER_EMAIL: 'hello@storepier.example' };

beforeAll(async () => {
  ({ d1, dispose } = await openPoolDb());
  platform = new PlatformDb(d1);
});

afterAll(async () => {
  await dispose?.();
});

beforeEach(async () => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => ok());
  vi.stubGlobal('fetch', fetchMock);
  await d1.prepare('DELETE FROM email_daily_sends').run();
});

afterEach(() => vi.unstubAllGlobals());

describe('platform sender', () => {
  it('returns null when either var is missing or blank', () => {
    expect(platformSender({})).toBeNull();
    expect(platformSender({ BREVO_API_KEY: 'test-api-key' })).toBeNull();
    expect(platformSender({ BREVO_SENDER_EMAIL: 'hello@storepier.example' })).toBeNull();
    expect(platformSender({ BREVO_API_KEY: '  ', BREVO_SENDER_EMAIL: 'hello@storepier.example' })).toBeNull();
    expect(platformSender({ BREVO_API_KEY: 'test-api-key', BREVO_SENDER_EMAIL: '  ' })).toBeNull();
  });

  it('sends one Brevo message as Storepier and counts the slot', async () => {
    const emailer = createPlatformEmail(vars, platform);
    expect(emailer).not.toBeNull();
    await emailer!.send(message(1));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(BREVO_ENDPOINT);
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)) as { sender: { email: string; name: string }; replyTo?: unknown };
    expect(body.sender).toEqual({ email: 'hello@storepier.example', name: 'Storepier' });
    expect(body.replyTo).toBeUndefined();
    expect(await sentToday(platform)).toBe(1);
  });

  it('throws on the second send when the cap is 1 and does not call fetch again', async () => {
    const emailer = createPlatformEmail(vars, platform, 1);
    expect(emailer).not.toBeNull();
    await emailer!.send(message(1));
    await expect(emailer!.send(message(2))).rejects.toBeInstanceOf(EmailCapReachedError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getEmailProvider throws outside a tenant scope', async () => {
    const { getEmailProvider } = await import('./index');
    await expect(getEmailProvider()).rejects.toThrow(/No tenant in scope/);
  });
});
