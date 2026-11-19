/** The newsletter sign-ups export. Pure. */

/**
 * One CSV field. Quoted only when it has to be (comma, quote, newline). A value a spreadsheet would read as a formula
 * (`=`, `+`, `-`, `@`, tab, carriage return at the start) gets a leading apostrophe, so opening the export in Excel
 * or Sheets can never run something a shopper typed. A valid address can start with `=`, `+` or `-`.
 */
export function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export interface SignupRow {
  email: string;
  /** D1 `datetime('now')`: `YYYY-MM-DD HH:MM:SS`, UTC. */
  createdAt: string;
}

/** Header plus one line per sign-up, CRLF-separated like the orders export. Dates are written as ISO-8601 UTC. */
export function signupsCsv(rows: readonly SignupRow[]): string {
  const iso = (value: string) => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value);
  const lines = [['Email', 'Signed up (UTC)'], ...rows.map((r) => [r.email, iso(r.createdAt)])];
  return lines.map((line) => line.map(csvField).join(',')).join('\r\n') + '\r\n';
}
