/**
 * Supplier export. Each store picks its own columns (`supplier_columns` JSON).
 * The file is CSV or a single-sheet xlsx. No network, no merchant-specific columns.
 */

export const SUPPLIER_FIELDS = ['order_ref', 'email', 'sku', 'name', 'quantity', 'line_total', 'status'] as const;
export type SupplierField = (typeof SUPPLIER_FIELDS)[number];

export interface SupplierColumn {
  header: string;
  field: SupplierField;
}

export interface SupplierLine {
  orderRef: string;
  email: string;
  sku: string;
  name: string;
  quantity: number;
  lineTotal: string;
  status: string;
  /** Product supplier, or Unassigned when the product has none. */
  supplier?: string;
  created?: string;
}

export const DEFAULT_SUPPLIER_COLUMNS: SupplierColumn[] = [
  { header: 'Order', field: 'order_ref' },
  { header: 'Email', field: 'email' },
  { header: 'SKU', field: 'sku' },
  { header: 'Name', field: 'name' },
  { header: 'Qty', field: 'quantity' },
  { header: 'Line total', field: 'line_total' },
  { header: 'Status', field: 'status' },
];

const FIELD_SET = new Set<string>(SUPPLIER_FIELDS);

/** Bad JSON or unknown fields fall back to the default map. Headers are trimmed and length-capped. */
export function parseSupplierColumns(raw: string | null | undefined): SupplierColumn[] {
  if (!raw) return DEFAULT_SUPPLIER_COLUMNS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_SUPPLIER_COLUMNS;
  }
  if (!Array.isArray(parsed)) return DEFAULT_SUPPLIER_COLUMNS;
  const columns: SupplierColumn[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== 'object') continue;
    const header = String((row as { header?: unknown }).header ?? '').trim().slice(0, 40);
    const field = String((row as { field?: unknown }).field ?? '');
    if (!header || !FIELD_SET.has(field)) continue;
    columns.push({ header, field: field as SupplierField });
  }
  return columns.length > 0 ? columns : DEFAULT_SUPPLIER_COLUMNS;
}

function cell(line: SupplierLine, field: SupplierField): string {
  switch (field) {
    case 'order_ref':
      return line.orderRef;
    case 'email':
      return line.email;
    case 'sku':
      return line.sku;
    case 'name':
      return line.name;
    case 'quantity':
      return String(line.quantity);
    case 'line_total':
      return line.lineTotal;
    case 'status':
      return line.status;
  }
}

export function supplierTable(lines: SupplierLine[], columns: SupplierColumn[]): { headers: string[]; rows: string[][] } {
  return {
    headers: columns.map((column) => column.header),
    rows: lines.map((line) => columns.map((column) => cell(line, column.field))),
  };
}

const esc = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

export function tableToCsv(table: { headers: string[]; rows: string[][] }): string {
  return [table.headers, ...table.rows].map((row) => row.map(esc).join(',')).join('\r\n') + '\r\n';
}

function xml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function splitBySupplier(lines: SupplierLine[]): Map<string, SupplierLine[]> {
  const groups = new Map<string, SupplierLine[]>();
  for (const line of lines) {
    const key = line.supplier?.trim() || 'Unassigned';
    const list = groups.get(key) ?? [];
    list.push(line);
    groups.set(key, list);
  }
  if (groups.size === 0) groups.set('Unassigned', []);
  return groups;
}

function sheetXml(table: { headers: string[]; rows: string[][] }): string {
  const rows = [table.headers, ...table.rows];
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((value, c) => `<c r="${colName(c)}${r + 1}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`)
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
}

/** Excel sheet names: 31 characters, no \ / ? * [ ]. A suffix is added only when two names collide. */
function excelSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const cleaned = raw.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet';
    const base = cleaned.slice(0, 31);
    const key = (value: string) => value.toLowerCase();
    if (!used.has(key(base))) {
      used.add(key(base));
      return base;
    }
    let n = 2;
    for (;;) {
      const suffix = ` ${n}`;
      const candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
      if (!used.has(key(candidate))) {
        used.add(key(candidate));
        return candidate;
      }
      n += 1;
    }
  });
}

/** One worksheet, stored (uncompressed) xlsx. Enough for a supplier to open in a spreadsheet. */
export function tableToXlsx(table: { headers: string[]; rows: string[][] }): Uint8Array {
  return tablesToXlsx([{ name: 'Orders', table }]);
}

export function tablesToXlsx(sheets: Array<{ name: string; table: { headers: string[]; rows: string[][] } }>): Uint8Array {
  const list = sheets.length > 0 ? sheets : [{ name: 'Orders', table: { headers: [], rows: [] } }];
  const overrides = list
    .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
    .join('');
  const sheetNames = excelSheetNames(list.map((sheet) => sheet.name));
  const sheetTags = list
    .map((_, i) => `<sheet name="${xml(sheetNames[i])}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  const rels = list
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('');
  const files: Array<[string, string]> = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${overrides}
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheetTags}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${rels}
</Relationships>`],
    ...list.map((sheet, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet.table)] as [string, string]),
  ];
  return zipStore(files.map(([name, text]) => [name, new TextEncoder().encode(text)] as [string, Uint8Array]));
}

export function zipTextFiles(files: Array<[string, string]>): Uint8Array {
  return zipStore(files.map(([name, text]) => [name, new TextEncoder().encode(text)] as [string, Uint8Array]));
}

export function zipBinaryFiles(files: Array<[string, Uint8Array]>): Uint8Array {
  return zipStore(files);
}

function colName(index: number): string {
  let n = index + 1;
  let name = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(files: Array<[string, Uint8Array]>): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(8, 0, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((n, part) => n + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** pending is the created order. pay moves it to paid. Anything else stays put. */
export function nextOrderStatus(current: string, action: 'pay'): 'paid' | null {
  if (action === 'pay' && current === 'pending') return 'paid';
  return null;
}
