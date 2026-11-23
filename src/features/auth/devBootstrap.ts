/**
 * Local-only repair for the Fill-in accounts in tools/lib/dev-accounts.mjs.
 * Creates the sample-store owner and rewrites a password hash that does not verify
 * with the current AUTH_PASSWORD_PEPPER. Production and non-local hosts return immediately.
 */
import { env } from 'cloudflare:workers';
import { tenantDb } from '../tenant/context';
import { DEV_OPERATOR_EMAIL, DEV_PASSWORD, DEV_STORE_SLUGS, devOwnerEmail } from '../../../tools/lib/dev-accounts.mjs';
import { hashPassword, verifyPassword } from './password';
import { getAccount, savePassword } from './store';

const ready = new Set<string>();

function localHost(hostname: string): boolean {
  const name = hostname.split(':')[0] ?? '';
  return name === 'localhost' || name.endsWith('.localhost');
}

function pepper(): string {
  return String((env as { AUTH_PASSWORD_PEPPER?: string }).AUTH_PASSWORD_PEPPER ?? '').trim();
}

async function repairPassword(email: string): Promise<void> {
  if (ready.has(email)) return;
  const secret = pepper();
  if (!secret) return;
  const account = await getAccount(email);
  const valid =
    account?.password_record && account.must_set_password !== 1
      ? (await verifyPassword(DEV_PASSWORD, account.password_record, secret)).ok
      : false;
  if (!valid) await savePassword(email, await hashPassword(DEV_PASSWORD, secret));
  ready.add(email);
}

async function ensureOwner(email: string): Promise<void> {
  const db = tenantDb();
  const existing = await db.selectOne<{ id: number }>('admin_users', { columns: ['id'], where: { email } });
  if (existing) return;
  await db.insert('admin_users', { email, role: 'owner', status: 'active', credential_version: 1 });
}

export async function repairDevSignIn(
  kind: 'admin' | 'operator',
  tenant: { slug?: string } | null,
  hostname: string,
): Promise<void> {
  if (import.meta.env.DEV !== true || !localHost(hostname)) return;
  try {
    if (kind === 'operator') {
      await repairPassword(DEV_OPERATOR_EMAIL);
      return;
    }
    const slug = tenant?.slug?.trim().toLowerCase() ?? '';
    const sampleSlugs = DEV_STORE_SLUGS as readonly string[];
    if (!sampleSlugs.includes(slug)) return;
    const email = devOwnerEmail(slug);
    await ensureOwner(email);
    await repairPassword(email);
  } catch (error) {
    console.error(JSON.stringify({ event: 'dev_account_repair', message: error instanceof Error ? error.message : 'failed' }));
  }
}
