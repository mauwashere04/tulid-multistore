import type { EmailMessage, EmailProvider } from './provider';

/**
 * Local email stand-in. send() keeps the message in memory and does not open a socket.
 * Used when BENCH_ENABLED=1 so owner notices can be checked without a provider account.
 */
const captured: EmailMessage[] = [];

export function capturedEmails(): readonly EmailMessage[] {
  return captured;
}

export function createLocalStubEmail(): EmailProvider {
  return {
    async send(msg: EmailMessage): Promise<void> {
      console.log(msg.subject, msg.text);
      captured.push(msg);
    },
  };
}
