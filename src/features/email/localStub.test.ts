import { describe, expect, it } from 'vitest';
import { capturedEmails, createLocalStubEmail } from './localStub';

describe('local email stub', () => {
  it('keeps the owner notice and does not throw', async () => {
    const before = capturedEmails().length;
    await createLocalStubEmail().send({
      to: 'owner@delta.test',
      subject: 'Paid order ord-1',
      text: 'paid',
      html: '<p>paid</p>',
    });
    expect(capturedEmails().length).toBe(before + 1);
    expect(capturedEmails().at(-1)?.to).toBe('owner@delta.test');
  });
});
