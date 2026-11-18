import type { TenantDb } from '../tenant/tenantDb';

/**
 * Per-store secrets with envelope encryption (Web Crypto, AES-256-GCM). Pure: no Workers imports; the master key is a
 * parameter, so the caller reads it from the Worker secret STOREPIER_MASTER_KEY.
 *
 *   master key   32 random bytes, base64, held only as the Worker secret STOREPIER_MASTER_KEY. Never stored in D1.
 *   data key     32 random bytes per store, made on first use, stored in `secrets` as the row '__dek:<version>',
 *                encrypted ("wrapped") with the master key.
 *   secret       one row per (store, name), encrypted with that store's data key.
 *
 * Why two layers: rotating the master key means re-wrapping one small row per store, not re-encrypting every secret,
 * and a leaked database dump alone reveals nothing without the Worker secret.
 *
 * Every ciphertext is bound to where it lives through the AES-GCM additional data (store id, name, key version):
 * copying a row to another store, or under another name, makes it fail to decrypt instead of decrypting there.
 *
 * Secret values are never logged and never appear in error messages. Failures say what went wrong in general terms.
 * (The older provider-key vault in store.ts, keyed by SECRETS_KEK, is separate and untouched.)
 */
export const CURRENT_KEY_VERSION = 1;
const NAME = /^[a-z][a-z0-9_.-]{0,63}$/;
const DEK_PREFIX = '__dek:';
const IV_BYTES = 12;
const MAX_SECRET_BYTES = 8 * 1024;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ── base64 ───────────────────────────────────────────────────────────────────────────────────────────────────
function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const bin = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ── keys ─────────────────────────────────────────────────────────────────────────────────────────────────────
/** Import the master key. `raw` is STOREPIER_MASTER_KEY: base64 of exactly 32 bytes. Throws without echoing it. */
export async function importMasterKey(raw: string | undefined): Promise<CryptoKey> {
  if (!raw || !raw.trim()) throw new Error('STOREPIER_MASTER_KEY is not set.');
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(raw.trim());
  } catch {
    throw new Error('STOREPIER_MASTER_KEY is not valid base64.');
  }
  if (bytes.length !== 32) throw new Error('STOREPIER_MASTER_KEY must be 32 random bytes, base64 encoded.');
  return crypto.subtle.importKey('raw', bytes as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function seal(key: CryptoKey, plaintext: Uint8Array, aad: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: textEncoder.encode(aad) as BufferSource },
    key,
    plaintext as BufferSource,
  );
  return { ciphertext: toBase64(new Uint8Array(sealed)), iv: toBase64(iv) };
}

async function open(key: CryptoKey, row: { ciphertext: string; iv: string }, aad: string): Promise<Uint8Array> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(row.iv) as BufferSource, additionalData: textEncoder.encode(aad) as BufferSource },
      key,
      fromBase64(row.ciphertext) as BufferSource,
    );
    return new Uint8Array(plain);
  } catch {
    throw new Error('A secret could not be decrypted (wrong master key, or the stored value was altered or moved).');
  }
}

interface SecretRow {
  name: string;
  ciphertext: string;
  iv: string;
  key_version: number;
}

const dekName = (version: number) => `${DEK_PREFIX}${version}`;
const dekAad = (tenantId: string, version: number) => `dek:${tenantId}:${version}`;
const secretAad = (tenantId: string, name: string, version: number) => `secret:${tenantId}:${name}:${version}`;

function checkName(name: string): void {
  if (!NAME.test(name)) throw new Error(`Invalid secret name ${JSON.stringify(name.slice(0, 40))}: lowercase letters, digits, dot, dash, underscore; must start with a letter.`);
}

async function unwrapDataKey(master: CryptoKey, tenantId: string, row: SecretRow): Promise<CryptoKey> {
  const raw = await open(master, row, dekAad(tenantId, row.key_version));
  return crypto.subtle.importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

const SELECT_ROW = 'SELECT name, ciphertext, iv, key_version FROM secrets WHERE tenant_id = :tenant AND name = ?1';

/** The store's current data key, created (and stored wrapped) on first use. */
async function currentDataKey(db: TenantDb, master: CryptoKey): Promise<{ key: CryptoKey; version: number }> {
  const version = CURRENT_KEY_VERSION;
  let row = await db.prepare(SELECT_ROW).bind(dekName(version)).first<SecretRow>();
  if (!row) {
    const fresh = crypto.getRandomValues(new Uint8Array(32));
    const wrapped = await seal(master, fresh, dekAad(db.tenantId, version));
    // DO NOTHING: if a concurrent request created the key first, theirs wins and we read it back below.
    await db
      .prepare(
        `INSERT INTO secrets (tenant_id, name, ciphertext, iv, key_version) VALUES (:tenant, ?1, ?2, ?3, ?4)
         ON CONFLICT(tenant_id, name) DO NOTHING`,
      )
      .bind(dekName(version), wrapped.ciphertext, wrapped.iv, version)
      .run();
    row = await db.prepare(SELECT_ROW).bind(dekName(version)).first<SecretRow>();
    if (!row) throw new Error('The data key for this store could not be stored.');
  }
  return { key: await unwrapDataKey(master, db.tenantId, row), version };
}

// ── public helpers ───────────────────────────────────────────────────────────────────────────────────────────
/**
 * Store (or replace) one secret for the store behind `db`. `masterKey` is STOREPIER_MASTER_KEY.
 *   await putSecret(tenantDb(), env.STOREPIER_MASTER_KEY, 'smtp_password', value);
 */
export async function putSecret(db: TenantDb, masterKey: string | undefined, name: string, value: string): Promise<void> {
  checkName(name);
  const bytes = textEncoder.encode(value);
  if (bytes.length > MAX_SECRET_BYTES) throw new Error(`A secret is limited to ${MAX_SECRET_BYTES} bytes.`);
  const master = await importMasterKey(masterKey);
  const { key, version } = await currentDataKey(db, master);
  const sealed = await seal(key, bytes, secretAad(db.tenantId, name, version));
  await db
    .prepare(
      `INSERT INTO secrets (tenant_id, name, ciphertext, iv, key_version) VALUES (:tenant, ?1, ?2, ?3, ?4)
       ON CONFLICT(tenant_id, name) DO UPDATE SET
         ciphertext = excluded.ciphertext, iv = excluded.iv, key_version = excluded.key_version`,
    )
    .bind(name, sealed.ciphertext, sealed.iv, version)
    .run();
}

/** One secret of the store behind `db`, or null when it was never set. Throws if it cannot be decrypted. */
export async function getSecret(db: TenantDb, masterKey: string | undefined, name: string): Promise<string | null> {
  checkName(name);
  const [secret, keys] = await db.batch<SecretRow>([
    db.prepare(SELECT_ROW).bind(name),
    db.prepare("SELECT name, ciphertext, iv, key_version FROM secrets WHERE tenant_id = :tenant AND substr(name, 1, 6) = '__dek:'"),
  ]);
  const row = secret.results?.[0];
  if (!row) return null;
  const wrapped = (keys.results ?? []).find((k) => k.name === dekName(row.key_version));
  if (!wrapped) throw new Error('The data key for this secret is missing.');
  const master = await importMasterKey(masterKey);
  const key = await unwrapDataKey(master, db.tenantId, wrapped);
  return textDecoder.decode(await open(key, row, secretAad(db.tenantId, name, row.key_version)));
}
