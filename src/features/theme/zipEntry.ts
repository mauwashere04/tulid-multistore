/**
 * Read one file out of a zip in the browser. The central-directory walk matches
 * src/features/import/uploadPicker.ts readZipCsv. That function is left as it is.
 */

export const THEME_ZIP_LIMITS = {
  file: 2 * 1024 * 1024,
  json: 200 * 1024,
} as const;

const CODE_EXTENSIONS = ['.astro', '.js', '.mjs', '.ts', '.css', '.html'];

export type ZipEntryCode = 'not_zip' | 'unsupported' | 'too_big' | 'empty' | 'missing' | 'code';

export type ZipEntryResult =
  | { ok: true; name: string; text: string }
  | { ok: false; code: ZipEntryCode };

interface CentralEntry {
  name: string;
  directory: boolean;
  method: number;
  flag: number;
  size: number;
  compressedSize: number;
  localOffset: number;
}

function readU16(view: DataView, offset: number): number | null {
  if (offset < 0 || offset + 2 > view.byteLength) return null;
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number | null {
  if (offset < 0 || offset + 4 > view.byteLength) return null;
  return view.getUint32(offset, true);
}

function hasZip64Locator(bytes: Uint8Array): boolean {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 4; i >= min; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x06 && bytes[i + 3] === 0x07) return true;
  }
  return false;
}

function findEocd(bytes: Uint8Array): number | null {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) return i;
  }
  return null;
}

function baseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] ?? path;
}

function isCodePath(name: string): boolean {
  const base = baseName(name).toLowerCase();
  return CODE_EXTENSIONS.some((ext) => base.endsWith(ext));
}

function isWanted(name: string, wantedName: string): boolean {
  if (name.endsWith('/')) return false;
  const parts = name.split('/');
  if (parts.length === 1) return parts[0] === wantedName;
  if (parts.length === 2) return parts[1] === wantedName;
  return false;
}

function listEntries(bytes: Uint8Array): CentralEntry[] | ZipEntryCode {
  if (bytes.length < 22) return 'not_zip';
  if (hasZip64Locator(bytes)) return 'unsupported';
  const eocd = findEocd(bytes);
  if (eocd == null) return 'not_zip';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = readU16(view, eocd + 10);
  const cdSize = readU32(view, eocd + 12);
  const cdOffset = readU32(view, eocd + 16);
  if (count == null || cdSize == null || cdOffset == null) return 'not_zip';
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return 'unsupported';
  const entries: CentralEntry[] = [];
  let cursor = cdOffset;
  for (let n = 0; n < count; n++) {
    const sig = readU32(view, cursor);
    if (sig !== 0x02014b50) return 'not_zip';
    const flag = readU16(view, cursor + 8);
    const method = readU16(view, cursor + 10);
    const compressedSize = readU32(view, cursor + 20);
    const size = readU32(view, cursor + 24);
    const nameLen = readU16(view, cursor + 28);
    const extraLen = readU16(view, cursor + 30);
    const commentLen = readU16(view, cursor + 32);
    const localOffset = readU32(view, cursor + 42);
    if (
      flag == null ||
      method == null ||
      compressedSize == null ||
      size == null ||
      nameLen == null ||
      extraLen == null ||
      commentLen == null ||
      localOffset == null
    ) {
      return 'not_zip';
    }
    if (compressedSize === 0xffffffff || size === 0xffffffff) return 'unsupported';
    const nameStart = cursor + 46;
    if (nameStart + nameLen > bytes.length) return 'not_zip';
    const name = new TextDecoder('utf-8').decode(bytes.subarray(nameStart, nameStart + nameLen));
    entries.push({
      name,
      directory: name.endsWith('/'),
      method,
      flag,
      size,
      compressedSize,
      localOffset,
    });
    cursor = nameStart + nameLen + extraLen + commentLen;
    if (cursor > bytes.length) return 'not_zip';
  }
  return entries;
}

export async function readZipEntry(
  bytes: Uint8Array,
  wantedName: string,
  inflate: (data: Uint8Array) => Promise<Uint8Array>,
  limits: { maxBytes?: number; maxJson?: number } = {},
): Promise<ZipEntryResult> {
  const maxBytes = limits.maxBytes ?? THEME_ZIP_LIMITS.file;
  const maxJson = limits.maxJson ?? THEME_ZIP_LIMITS.json;
  try {
    if (bytes.length > maxBytes) return { ok: false, code: 'too_big' };
    const listed = listEntries(bytes);
    if (typeof listed === 'string') return { ok: false, code: listed };
    if (listed.some((entry) => !entry.directory && isCodePath(entry.name))) return { ok: false, code: 'code' };
    if (listed.some((entry) => (entry.flag & 1) !== 0)) return { ok: false, code: 'unsupported' };
    const matches = listed.filter((entry) => isWanted(entry.name, wantedName));
    const entry = matches.find((item) => !item.name.includes('/')) ?? matches[0];
    if (!entry) return { ok: false, code: 'missing' };
    if (entry.method !== 0 && entry.method !== 8) return { ok: false, code: 'unsupported' };
    if (entry.size > maxJson || entry.compressedSize > maxBytes) return { ok: false, code: 'too_big' };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const localSig = readU32(view, entry.localOffset);
    if (localSig !== 0x04034b50) return { ok: false, code: 'not_zip' };
    const localName = readU16(view, entry.localOffset + 26);
    const localExtra = readU16(view, entry.localOffset + 28);
    if (localName == null || localExtra == null) return { ok: false, code: 'not_zip' };
    const dataStart = entry.localOffset + 30 + localName + localExtra;
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > bytes.length) return { ok: false, code: 'not_zip' };
    const payload = bytes.subarray(dataStart, dataEnd);
    const raw = entry.method === 0 ? payload : await inflate(payload);
    if (raw.length > maxJson) return { ok: false, code: 'too_big' };
    let text = new TextDecoder('utf-8').decode(raw);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.length === 0) return { ok: false, code: 'empty' };
    if (text.length > maxJson) return { ok: false, code: 'too_big' };
    return { ok: true, name: baseName(entry.name), text };
  } catch {
    return { ok: false, code: 'not_zip' };
  }
}
