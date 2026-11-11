// Scratch switch for the "bundle size without stripe" measurement.
//   node tools/swap-stripe.mjs stub       save src/features/payments/stripe.ts, replace it with a stub that does
//                                          not import the `stripe` package
//   node tools/swap-stripe.mjs restore    put the original back and verify it byte for byte (sha256)
// package.json and node_modules are never touched; with no import left, the bundler drops the dependency.
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src', 'features', 'payments', 'stripe.ts');
const backup = join(root, '.spike', 'stripe.ts.orig');
const hashFile = join(root, '.spike', 'stripe.ts.sha256');
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

const STUB = `// SCRATCH STUB written by tools/swap-stripe.mjs (bundle-size measurement). Restore with: node tools/swap-stripe.mjs restore
import type { PaymentProvider } from './provider';

export function classifyRateDelivery(
  metadata: Record<string, string> | null | undefined,
): 'pickup' | 'shipping' | 'unknown' {
  const d = metadata?.delivery;
  return d === 'pickup' ? 'pickup' : d === 'shipping' ? 'shipping' : 'unknown';
}

export function createStripeProvider(_secretKey: string, _webhookSecret: string): PaymentProvider {
  throw new Error('stripe removed for the size measurement');
}
`;

const cmd = process.argv[2];
if (cmd === 'stub') {
  if (existsSync(backup)) {
    console.error('A backup already exists (.spike/stripe.ts.orig). Run "restore" first.');
    process.exit(1);
  }
  mkdirSync(dirname(backup), { recursive: true });
  copyFileSync(target, backup);
  writeFileSync(hashFile, sha(target) + '\n');
  writeFileSync(target, STUB);
  console.log('stripe.ts replaced with a stub. Original saved to .spike/stripe.ts.orig');
} else if (cmd === 'restore') {
  if (!existsSync(backup)) {
    console.error('No backup found; nothing to restore.');
    process.exit(1);
  }
  copyFileSync(backup, target);
  const want = readFileSync(hashFile, 'utf8').trim();
  const got = sha(target);
  if (want !== got) {
    console.error(`Restore mismatch: expected ${want}, got ${got}`);
    process.exit(1);
  }
  console.log(`stripe.ts restored, sha256 ${got} matches the original.`);
} else {
  console.error('Usage: node tools/swap-stripe.mjs stub|restore');
  process.exit(1);
}
