import type { EmailProvider } from './provider';

/**
 * SMTP adapter: a STUB. It fixes the shape ("send from my own mailbox", e.g. a Gmail app password over port 465 or
 * 587, which Workers TCP sockets allow) so the provider switch and the per-store credentials have somewhere to
 * land, but it does not open a connection yet. Every send fails loudly instead of pretending to deliver.
 */
export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  from: { email: string; name: string };
}

export function createSmtpEmail(_config: SmtpConfig): EmailProvider {
  return {
    async send(): Promise<void> {
      throw new Error('The SMTP email adapter is not implemented yet. Use the Brevo, Resend or Cloudflare provider.');
    },
  };
}
