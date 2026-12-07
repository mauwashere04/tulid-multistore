export const UPLOAD_LIMITS = {
  csv: 5242880,
  zip: 26214400,
  entry: 5242880,
} as const;

export const UPLOAD_MESSAGES = {
  zoneShopify: 'Drag a Shopify products CSV or a .zip here, or browse',
  zoneLines: 'Drag a .csv file here, or browse',
  hintShopify: 'Up to 5 MB for a CSV, 25 MB for a zip. The file is read in your browser.',
  hintLines: 'Up to 5 MB.',
  browse: 'Browse files',
  remove: 'Remove',
  paste: 'Paste CSV instead',
  wrongType: 'That file type is not supported. Drop a .csv, or a .zip that contains one.',
  tooBig: 'That file is too large ({size}). The limit is 5 MB for a CSV and 25 MB for a zip.',
  noCsv: 'No .csv file was found inside that zip.',
  notZip: 'That file could not be read as a zip.',
  unsupported: 'That zip uses encryption or an unsupported format. Export a plain CSV or zip again.',
  empty: 'That file is empty.',
} as const;

export type FileKind = 'csv' | 'zip' | 'text' | 'other';
export type ZipCode = 'not_zip' | 'no_csv' | 'unsupported' | 'too_big' | 'empty';

export interface ZipEntryPick {
  name: string;
  size: number;
  directory?: boolean;
}

export function classifyFile(name: string, type: string): FileKind {
  const lower = name.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';
  if (ext === '.csv') return 'csv';
  if (ext === '.zip') return 'zip';
  if (ext === '.txt') return 'text';
  const mime = type.toLowerCase();
  if (mime === 'text/csv' || mime === 'application/csv') return 'csv';
  if (mime === 'application/zip' || mime === 'application/x-zip-compressed') return 'zip';
  if (mime === 'text/plain') return 'text';
  return 'other';
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function tooBigMessage(bytes: number): string {
  return UPLOAD_MESSAGES.tooBig.replace('{size}', formatBytes(bytes));
}

function baseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] ?? path;
}

export function chooseCsvEntry<T extends ZipEntryPick>(entries: T[]): T | null {
  const csvs = entries.filter((entry) => {
    if (entry.directory) return false;
    const name = entry.name.replace(/\\/g, '/');
    if (name.startsWith('__MACOSX/')) return false;
    const base = baseName(name);
    if (base.startsWith('._')) return false;
    return base.toLowerCase().endsWith('.csv');
  });
  if (csvs.length === 0) return null;
  const products = csvs.filter((entry) => baseName(entry.name).toLowerCase().includes('products'));
  const pool = products.length > 0 ? products : csvs;
  return pool.reduce((best, entry) => (entry.size > best.size ? entry : best));
}

function readU16(view: DataView, offset: number): number | null {
  if (offset < 0 || offset + 2 > view.byteLength) return null;
  return view.getUint16(offset, true);
}

function readU32(view: DataView, offset: number): number | null {
  if (offset < 0 || offset + 4 > view.byteLength) return null;
  return view.getUint32(offset, true);
}

function findEocd(bytes: Uint8Array): number | null {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= min; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) return i;
  }
  return null;
}

function hasZip64Locator(bytes: Uint8Array): boolean {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 4; i >= min; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x06 && bytes[i + 3] === 0x07) return true;
  }
  return false;
}

interface CentralEntry extends ZipEntryPick {
  method: number;
  flag: number;
  compressedSize: number;
  localOffset: number;
}

export async function readZipCsv(
  bytes: Uint8Array,
  inflate: (data: Uint8Array) => Promise<Uint8Array>,
): Promise<{ ok: true; name: string; text: string } | { ok: false; code: ZipCode }> {
  try {
    if (bytes.length < 22) return { ok: false, code: 'not_zip' };
    if (hasZip64Locator(bytes)) return { ok: false, code: 'unsupported' };
    const eocd = findEocd(bytes);
    if (eocd == null) return { ok: false, code: 'not_zip' };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = readU16(view, eocd + 10);
    const cdSize = readU32(view, eocd + 12);
    const cdOffset = readU32(view, eocd + 16);
    if (count == null || cdSize == null || cdOffset == null) return { ok: false, code: 'not_zip' };
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return { ok: false, code: 'unsupported' };
    const entries: CentralEntry[] = [];
    let cursor = cdOffset;
    for (let n = 0; n < count; n++) {
      const sig = readU32(view, cursor);
      if (sig !== 0x02014b50) return { ok: false, code: 'not_zip' };
      const flag = readU16(view, cursor + 8);
      const method = readU16(view, cursor + 10);
      const compressedSize = readU32(view, cursor + 20);
      const size = readU32(view, cursor + 24);
      const nameLen = readU16(view, cursor + 28);
      const extraLen = readU16(view, cursor + 30);
      const commentLen = readU16(view, cursor + 32);
      const localOffset = readU32(view, cursor + 42);
      if (flag == null || method == null || compressedSize == null || size == null || nameLen == null || extraLen == null || commentLen == null || localOffset == null) {
        return { ok: false, code: 'not_zip' };
      }
      if (compressedSize === 0xffffffff || size === 0xffffffff) return { ok: false, code: 'unsupported' };
      const nameStart = cursor + 46;
      if (nameStart + nameLen > bytes.length) return { ok: false, code: 'not_zip' };
      const name = new TextDecoder('utf-8').decode(bytes.subarray(nameStart, nameStart + nameLen));
      entries.push({
        name,
        size,
        directory: name.endsWith('/'),
        method,
        flag,
        compressedSize,
        localOffset,
      });
      cursor = nameStart + nameLen + extraLen + commentLen;
      if (cursor > bytes.length) return { ok: false, code: 'not_zip' };
    }
    const chosen = chooseCsvEntry(entries);
    if (!chosen) return { ok: false, code: 'no_csv' };
    const entry = chosen as CentralEntry;
    if ((entry.flag & 1) !== 0) return { ok: false, code: 'unsupported' };
    if (entry.size > UPLOAD_LIMITS.entry || entry.compressedSize > UPLOAD_LIMITS.entry) return { ok: false, code: 'too_big' };
    if (entry.method !== 0 && entry.method !== 8) return { ok: false, code: 'unsupported' };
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
    let text = new TextDecoder('utf-8').decode(raw);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    if (text.length === 0) return { ok: false, code: 'empty' };
    return { ok: true, name: baseName(entry.name), text };
  } catch {
    return { ok: false, code: 'not_zip' };
  }
}

export async function browserInflate(bytes: Uint8Array): Promise<Uint8Array | { ok: false; code: 'unsupported' }> {
  const Stream = (globalThis as { DecompressionStream?: new (format: string) => { readable: ReadableStream; writable: WritableStream } }).DecompressionStream;
  if (typeof Stream !== 'function') return { ok: false, code: 'unsupported' };
  const stream = new Stream('deflate-raw');
  const writer = stream.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    total += step.value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function countLines(text: string): number {
  return text.split(/\r?\n/).filter((line) => line.trim() !== '').length;
}

export function countShopifyCsv(text: string): { rows: number; products: number } {
  const records: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += char;
      continue;
    }
    if (char === '"') {
      quoted = true;
      continue;
    }
    if (char === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      records.push(row);
      row = [];
      cell = '';
      continue;
    }
    cell += char;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    records.push(row);
  }
  if (records.length === 0) return { rows: 0, products: 0 };
  const header = records[0].map((value) => value.trim().toLowerCase());
  const handleAt = header.indexOf('handle');
  const products = new Set<string>();
  let rows = 0;
  for (let i = 1; i < records.length; i++) {
    const fields = records[i];
    if (fields.every((value) => value.trim() === '')) continue;
    rows++;
    if (handleAt >= 0) {
      const handle = (fields[handleAt] ?? '').trim();
      if (handle) products.add(handle);
    }
  }
  return { rows, products: products.size };
}
