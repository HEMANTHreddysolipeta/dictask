// Shared helpers: errors, JSON replies, and wall-clock time in the caller's timezone.
import { parseIso, iso, hhmm, DAY } from '../../desktop/src/logic.js';

export const RealDate = Date;
export class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
export const bad = (msg) => { throw new ApiError(400, 'invalid_request', msg); };

export const sha256hex = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

export function checkTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return bad('`timezone` must be an IANA name like Asia/Kolkata.'); }
}

/** Minutes the zone is ahead of UTC at the given instant. */
export function offsetMin(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new RealDate(ms)).map((x) => [x.type, x.value]));
  return Math.round((RealDate.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Runs fn (synchronously!) with Date shifted so the UTC-based runtime's "local" time equals the wall clock in tz. */
export function onWallClock(tz, fn) {
  // Workers' own zone is UTC (getTimezoneOffset 0); subtracting it keeps this right under Node in any zone too.
  const shift = (offsetMin(tz, RealDate.now()) + new RealDate().getTimezoneOffset()) * 60000;
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + shift); }
    static now() { return RealDate.now() + shift; }
  };
  try { return fn(); } finally { globalThis.Date = RealDate; }
}

/** epoch day + minutes (wall clock in tz) → "2026-12-04T17:00:00+05:30"; date only when there is no time. */
export function isoOut(ed, min, tz) {
  if (ed == null) return null;
  if (min == null) return iso(ed);
  const wall = ed * DAY + min * 60000;
  const off = offsetMin(tz, wall - offsetMin(tz, wall) * 60000), a = Math.abs(off);
  return `${iso(ed)}T${hhmm(min)}:00${off < 0 ? '-' : '+'}${hhmm(a)}`;
}

const NONE = { dueEpochDay: null, dueMinute: null };
/** "2026-12-04", or an ISO date-time (with or without offset) → epoch day + minutes on tz's wall clock. null = not a valid date. */
export function dueIn(due, tz) {
  if (due == null || due === '') return NONE;
  if (typeof due !== 'string') return null;
  const d = parseIso(due);
  if (d != null) return iso(d) === due ? { dueEpochDay: d, dueMinute: null } : null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(due);
  if (!m || +m[2] > 23 || +m[3] > 59) return null;
  if (!m[4]) { const day = parseIso(m[1]); return day != null && iso(day) === m[1] ? { dueEpochDay: day, dueMinute: +m[2] * 60 + +m[3] } : null; }
  const ms = RealDate.parse(due.replace(/([+-]\d{2})(\d{2})$/, '$1:$2').replace(' ', 'T'));
  if (Number.isNaN(ms)) return null;
  const wall = ms + offsetMin(tz, ms) * 60000;
  return { dueEpochDay: Math.floor(wall / DAY), dueMinute: Math.floor((wall % DAY) / 60000) };
}
