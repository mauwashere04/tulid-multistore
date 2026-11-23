// Round timing log. No dependencies. `mark` never throws.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const logPath = resolve(root, '.round-timing.log');
const tablePath = resolve(root, 'e2e-results', 'round-timing.md');

function runningAsCli() {
  const entry = process.argv[1];
  if (!entry) return false;
  return resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
}

/** `at` is when the line is written (the end of a timed step). */
export function mark(step, seconds, extra) {
  try {
    const line = { at: new Date().toISOString(), step, seconds };
    if (extra !== undefined) line.extra = extra;
    appendFileSync(logPath, `${JSON.stringify(line)}\n`);
  } catch {
    // never throws
  }
}

function startMs(entry) {
  const at = Date.parse(entry.at);
  const seconds = Number(entry.seconds);
  if (!Number.isFinite(at)) return Date.now();
  if (!Number.isFinite(seconds)) return at;
  return at - seconds * 1000;
}

function endMs(entry) {
  const at = Date.parse(entry.at);
  return Number.isFinite(at) ? at : Date.now();
}

function formatSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(1);
}

function formatStamp(ms) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(ms);
}

export function printTable() {
  try {
    const text = readFileSync(logPath, 'utf8');
    const entries = text
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
    const rows = ['| Step | Started | Seconds |', '| --- | --- | --- |'];
    let cursor = entries.length ? endMs(entries[0]) : 0;
    entries.forEach((entry, i) => {
      const start = startMs(entry);
      const end = endMs(entry);
      const seconds = entry.seconds == null ? '' : formatSeconds(entry.seconds);
      if (i === 0) {
        rows.push(`| ${entry.step} | ${formatStamp(start)} | ${seconds} |`);
        return;
      }
      if (start < cursor) {
        rows.push(`| ${entry.step} (includes the steps above) | ${formatStamp(start)} | ${seconds} |`);
        if (end > cursor) cursor = end;
        return;
      }
      const gap = (start - cursor) / 1000;
      if (gap >= 1) {
        rows.push(`| Claude work (reading/editing/fixing) | ${formatStamp(cursor)} | ${formatSeconds(gap)} |`);
      }
      rows.push(`| ${entry.step} | ${formatStamp(start)} | ${seconds} |`);
      if (end > cursor) cursor = end;
    });
    const origin = entries.find((entry) => entry.step === 'round:start') ?? entries[0];
    const last = entries[entries.length - 1];
    const total = origin && last ? (endMs(last) - Date.parse(origin.at)) / 1000 : 0;
    rows.push(`| **Total** | | ${formatSeconds(total)} |`);
    const table = rows.join('\n');
    console.log(`\n${table}`);
    try {
      mkdirSync(dirname(tablePath), { recursive: true });
      writeFileSync(tablePath, `${table}\n`);
    } catch {
      // the printed table is the session report
    }
  } catch (error) {
    console.error(`round timing table unavailable: ${error instanceof Error ? error.message : error}`);
  }
}

if (runningAsCli() && process.argv[2] === 'start') {
  writeFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), step: 'round:start' })}\n`);
}
