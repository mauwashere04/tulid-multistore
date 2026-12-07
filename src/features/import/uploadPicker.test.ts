// @ts-ignore node:zlib is provided by the Vitest runtime; the worker tsconfig has no Node types
import * as zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { browserInflate, chooseCsvEntry, classifyFile, countShopifyCsv, formatBytes, readZipCsv } from './uploadPicker';

const deflateRawSync = zlib.deflateRawSync as (data: Uint8Array) => Uint8Array;
const inflateRawSync = zlib.inflateRawSync as (data: Uint8Array) => Uint8Array;

function u16(n: number): Uint8Array {
  const buf = new Uint8Array(2);
  new DataView(buf.buffer).setUint16(0, n, true);
  return buf;
}
function u32(n: number): Uint8Array {
  const buf = new Uint8Array(4);
  new DataView(buf.buffer).setUint32(0, n >>> 0, true);
  return buf;
}
function concat(parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function makeZip(entries: { name: string; data: Uint8Array; method?: 0 | 8; flag?: number; size?: number; compressedSize?: number }[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 0;
    const stored = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const name = bytes(entry.name);
    const compressedSize = entry.compressedSize ?? stored.length;
    const size = entry.size ?? entry.data.length;
    const local = concat([
      u32(0x04034b50), u16(20), u16(entry.flag ?? 0), u16(method), u16(0), u16(0), u32(0),
      u32(stored.length), u32(entry.data.length), u16(name.length), u16(0), name, stored,
    ]);
    const central = concat([
      u32(0x02014b50), u16(20), u16(20), u16(entry.flag ?? 0), u16(method), u16(0), u16(0), u32(0),
      u32(compressedSize), u32(size), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name,
    ]);
    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cd = concat(centrals);
  const eocd = concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cd.length), u32(offset), u16(0)]);
  return concat([...locals, cd, eocd]);
}

const inflate = async (data: Uint8Array) => inflateRawSync(data);

describe('upload picker', () => {
  it('reads a stored csv and a deflated csv', async () => {
    const stored = await readZipCsv(makeZip([{ name: 'products.csv', data: bytes('Handle\na\n') }]), inflate);
    expect(stored).toEqual({ ok: true, name: 'products.csv', text: 'Handle\na\n' });
    const deflated = await readZipCsv(makeZip([{ name: 'export.csv', data: bytes('Handle\nb\n'), method: 8 }]), inflate);
    expect(deflated).toEqual({ ok: true, name: 'export.csv', text: 'Handle\nb\n' });
  });

  it('reads a method-8 zip through the browser inflater', async () => {
    const csv = `Handle,Title\n${'hat,Wool hat\n'.repeat(400)}`;
    expect(new TextEncoder().encode(csv).byteLength).toBeGreaterThan(3000);
    const read = await readZipCsv(makeZip([{ name: 'products.csv', data: bytes(csv), method: 8 }]), async (data) => {
      const inflated = await browserInflate(data);
      if (!(inflated instanceof Uint8Array)) throw new Error(inflated.code);
      return inflated;
    });
    expect(read).toEqual({ ok: true, name: 'products.csv', text: csv });
  }, 5000);

  it('prefers a products csv and ignores macos junk', async () => {
    const zip = makeZip([
      { name: 'other.csv', data: bytes('x'.repeat(40)) },
      { name: 'products.csv', data: bytes('Handle\nz\n') },
      { name: '__MACOSX/products.csv', data: bytes('Handle\njunk\n') },
      { name: '._products.csv', data: bytes('Handle\njunk\n') },
    ]);
    const read = await readZipCsv(zip, inflate);
    expect(read).toMatchObject({ ok: true, name: 'products.csv', text: 'Handle\nz\n' });
    expect(chooseCsvEntry([
      { name: 'a.csv', size: 10 },
      { name: 'b.csv', size: 50 },
    ])).toEqual({ name: 'b.csv', size: 50 });
  });

  it('rejects bad zips', async () => {
    expect(await readZipCsv(makeZip([{ name: 'notes.txt', data: bytes('hi') }]), inflate)).toEqual({ ok: false, code: 'no_csv' });
    expect(await readZipCsv(new Uint8Array([1, 2, 3, 4]), inflate)).toEqual({ ok: false, code: 'not_zip' });
    const whole = makeZip([{ name: 'products.csv', data: bytes('Handle\na\n') }]);
    expect(await readZipCsv(whole.slice(0, 20), inflate)).toEqual({ ok: false, code: 'not_zip' });
    expect(await readZipCsv(makeZip([{ name: 'products.csv', data: bytes('x'), flag: 1 }]), inflate)).toEqual({ ok: false, code: 'unsupported' });
    expect(await readZipCsv(makeZip([{ name: 'products.csv', data: bytes('x'), size: 5242881 }]), inflate)).toEqual({ ok: false, code: 'too_big' });
    expect(await readZipCsv(makeZip([{ name: 'products.csv', data: new Uint8Array(0) }]), inflate)).toEqual({ ok: false, code: 'empty' });
  });

  it('strips a leading BOM', async () => {
    const text = await readZipCsv(makeZip([{ name: 'products.csv', data: bytes('\uFEFFHandle\na\n') }]), inflate);
    expect(text).toEqual({ ok: true, name: 'products.csv', text: 'Handle\na\n' });
  });

  it('classifies files and formats sizes', () => {
    expect(classifyFile('a.CSV', '')).toBe('csv');
    expect(classifyFile('a.zip', '')).toBe('zip');
    expect(classifyFile('a.txt', '')).toBe('text');
    expect(classifyFile('a.bin', 'text/csv')).toBe('csv');
    expect(classifyFile('a.bin', 'application/zip')).toBe('zip');
    expect(classifyFile('a.bin', 'text/plain')).toBe('text');
    expect(classifyFile('a.bin', 'application/octet-stream')).toBe('other');
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(42200)).toBe('41.2 KB');
    expect(formatBytes(3565158)).toBe('3.4 MB');
  });

  it('counts shopify rows with quotes and an embedded newline', () => {
    const csv = 'Handle,Title\n"hat","A ""wool"" hat"\nscarf,"line\nstill scarf"\nhat,again\n';
    expect(countShopifyCsv(csv)).toEqual({ rows: 3, products: 2 });
  });
});
