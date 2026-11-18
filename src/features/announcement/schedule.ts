/**
 * Announcement schedule. Stored as UTC ISO strings; entered and shown in the store's IANA time zone.
 * Intl only — no date library, and nothing here touches the runtime bindings, so it runs in tests and in the browser.
 */

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Offset (minutes, local minus UTC) of `timeZone` at the instant `utcMs`. */
function offsetMinutes(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return (asUtc - Math.floor(utcMs / 1000) * 1000) / 60000;
}

/**
 * `YYYY-MM-DDTHH:mm` read as wall-clock time in `timeZone` -> UTC ISO string, or null when it is not a real date.
 * Two passes settle the offset when the wall time sits next to a daylight-saving change.
 */
export function zonedLocalToUtc(local: string, timeZone: string): string | null {
  const m = LOCAL.exec(local.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const check = new Date(naive);
  // Date.UTC rolls 2026-02-30 into March; a round trip catches it.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d || h > 23 || mi > 59) {
    return null;
  }
  try {
    const first = naive - offsetMinutes(naive, timeZone) * 60000;
    const second = naive - offsetMinutes(first, timeZone) * 60000;
    return new Date(second).toISOString();
  } catch {
    return null;
  }
}

/** UTC ISO string -> `YYYY-MM-DDTHH:mm` in `timeZone`, the value a datetime-local input takes. '' for empty/invalid. */
export function utcToZonedLocal(iso: string, timeZone: string): string {
  const ms = Date.parse(iso);
  if (!iso || Number.isNaN(ms)) return '';
  try {
    const shifted = new Date(ms + offsetMinutes(ms, timeZone) * 60000);
    return shifted.toISOString().slice(0, 16);
  } catch {
    return '';
  }
}

/** Open from `startsAt` (inclusive) up to `endsAt` (exclusive). An empty bound is open on that side. */
export function isWithinWindow(startsAt: string, endsAt: string, now: Date): boolean {
  const t = now.getTime();
  const start = startsAt ? Date.parse(startsAt) : Number.NaN;
  const end = endsAt ? Date.parse(endsAt) : Number.NaN;
  if (!Number.isNaN(start) && t < start) return false;
  if (!Number.isNaN(end) && t >= end) return false;
  return true;
}
