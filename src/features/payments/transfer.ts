/** Manual bank transfer or e-wallet. Accounts live in one settings JSON value. */

export interface TransferAccount {
  bank: string;
  name: string;
  number: string;
  /** Storage key or an https URL for the QR image. */
  qr: string;
}

const MAX = 8;

export function parseTransferAccounts(raw: string | null | undefined): TransferAccount[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX).flatMap((row) => {
      if (!row || typeof row !== 'object') return [];
      const item = row as Record<string, unknown>;
      const account: TransferAccount = {
        bank: String(item.bank ?? '').trim().slice(0, 60),
        name: String(item.name ?? '').trim().slice(0, 80),
        number: String(item.number ?? '').trim().slice(0, 40),
        qr: String(item.qr ?? '').trim().slice(0, 300),
      };
      return account.bank && account.number ? [account] : [];
    });
  } catch {
    return [];
  }
}

export function accountsJson(accounts: TransferAccount[]): string {
  return JSON.stringify(accounts.slice(0, MAX));
}

export const PROOF_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
export const PROOF_MAX_BYTES = 5 * 1024 * 1024;
export const QR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
export const QR_MAX_BYTES = 2 * 1024 * 1024;
