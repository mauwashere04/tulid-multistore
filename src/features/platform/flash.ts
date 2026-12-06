import type { AstroCookies } from 'astro';

/** One-time message carried from a POST (create, invite) onto the next GET. The invite link is shown once. */
const NAME = 'op_flash';

export interface OperatorFlash {
  tone: 'success' | 'error';
  text: string;
  inviteUrl?: string;
  /** Whether the invitation email was sent. Absent on older flashes. */
  inviteMail?: 'sent' | 'skipped' | 'failed';
  inviteEmail?: string;
}

export function setOperatorFlash(cookies: AstroCookies, flash: OperatorFlash, secure: boolean): void {
  cookies.set(NAME, JSON.stringify(flash), {
    path: '/op',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: 120,
  });
}

export function takeOperatorFlash(cookies: AstroCookies): OperatorFlash | null {
  const raw = cookies.get(NAME)?.value;
  if (!raw) return null;
  cookies.delete(NAME, { path: '/op' });
  try {
    const parsed = JSON.parse(raw) as OperatorFlash;
    if (!parsed || (parsed.tone !== 'success' && parsed.tone !== 'error') || typeof parsed.text !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}
