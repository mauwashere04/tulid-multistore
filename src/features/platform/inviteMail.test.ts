import { describe, expect, it, vi } from 'vitest';
import { deliverOwnerInvite, type InviteMailResult } from './inviteMail.ts';
import type { EmailMessage, EmailProvider } from '../email/provider.ts';

const input = { to: 'owner@example.com', url: 'https://example.com/app/verify?token=abc', storeName: 'Gamma' };

function provider(send: EmailProvider['send']): EmailProvider {
  return { send };
}

describe('owner invitation email', () => {
  it('sends when a platform provider exists and still returns the link', async () => {
    const seen: EmailMessage[] = [];
    const send = async (message: EmailMessage) => {
      seen.push(message);
    };
    const mailed: InviteMailResult = await deliverOwnerInvite(provider(send), input);
    expect(mailed).toBe('sent');
    const first = seen[0];
    expect(first).toBeDefined();
    expect(first?.to).toBe(input.to);
    expect(first?.category).toBe('auth');
    expect(first?.text).toContain(input.url);
  });

  it('skips the send when the platform provider is missing and keeps the link', async () => {
    const mailed = await deliverOwnerInvite(null, input);
    expect(mailed).toBe('skipped');
    expect(input.url).toContain('/app/verify');
  });

  it('keeps the link when the send throws', async () => {
    const send = vi.fn(async () => {
      throw new Error('brevo down');
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const mailed = await deliverOwnerInvite(provider(send), input);
    expect(mailed).toBe('failed');
    expect(input.url).toContain('token=abc');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
