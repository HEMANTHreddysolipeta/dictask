// Dictask API (Cloudflare Worker). Step 1: POST /v1/parse — text in, task actions out. Stateless.
// The parsing rules come straight from the desktop app's logic.js so the API means the same thing as the apps.
import { buildParseRequest, readDrafts, draftToTask, applyDraft, parseIso, iso, hhmm, DAY } from '../../desktop/src/logic.js';

const GROQ = 'https://api.groq.com/openai/v1/chat/completions';
const PARSE_MODEL = 'openai/gpt-oss-120b';
const FALLBACK_MODEL = 'openai/gpt-oss-20b';
const MAX_TEXT = 2000, MAX_ITEMS = 200, MAX_CONTEXT = 10;
const PRIORITY = ['none', 'low', 'medium', 'high'];
const RealDate = Date;

class ApiError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export default {
  async fetch(req, env) {
    try {
      const url = new URL(req.url);
      if (url.pathname !== '/v1/parse') throw new ApiError(404, 'not_found', 'Unknown endpoint.');
      if (req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Use POST.');
      const key = await authenticate(req, env);
      let body;
      try { body = await req.json(); } catch { throw new ApiError(400, 'invalid_json', 'Body must be JSON.'); }
      return json(200, await parse(validate(body), key.groqKey));
    } catch (e) {
      if (e instanceof ApiError) return json(e.status, { error: { code: e.code, message: e.message } });
      console.error(e);
      return json(500, { error: { code: 'internal', message: 'Something went wrong.' } });
    }
  },
};

// ---- auth: API_KEYS secret maps sha256(key) → { owner, groqKey, scopes } ----
async function authenticate(req, env) {
  const m = /^Bearer\s+(dk_live_\S+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) throw new ApiError(401, 'unauthorized', 'Send Authorization: Bearer dk_live_…');
  let keys;
  try { keys = JSON.parse(env.API_KEYS || '{}'); } catch { keys = {}; }
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(m[1])))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const k = keys[hash];
  if (!k || !(k.scopes || []).includes('parse')) throw new ApiError(401, 'unauthorized', 'Invalid API key.');
  if (!k.groqKey) throw new ApiError(500, 'misconfigured', 'This key has no Groq key attached.');
  return k;
}

// ---- input ----
function validate(b) {
  const bad = (msg) => { throw new ApiError(400, 'invalid_request', msg); };
  if (!b || typeof b !== 'object') bad('Body must be a JSON object.');
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (!text) bad('`text` is required.');
  if (text.length > MAX_TEXT) bad(`\`text\` is over ${MAX_TEXT} characters.`);
  const timezone = b.timezone ?? 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); } catch { bad('`timezone` must be an IANA name like Asia/Kolkata.'); }
  const c = b.context ?? {};
  if (typeof c !== 'object') bad('`context` must be an object.');
  const arr = (name, check) => {
    const a = c[name] ?? [];
    if (!Array.isArray(a)) bad(`\`context.${name}\` must be an array.`);
    if (a.length > MAX_ITEMS) bad(`\`context.${name}\` has over ${MAX_ITEMS} items.`);
    a.forEach((x, i) => check(x) || bad(`\`context.${name}[${i}]\` is invalid.`));
    return a;
  };
  const idOk = (x) => typeof x.id === 'string' || typeof x.id === 'number';
  const contacts = arr('contacts', (x) => x && idOk(x) && typeof x.name === 'string');
  const openTasks = arr('open_tasks', (x) => x && idOk(x) && typeof x.title === 'string' && (x.due == null || typeof x.due === 'string'));
  const lists = arr('lists', (x) => typeof x === 'string');
  return { text, timezone, contacts, openTasks, lists };
}

// ---- time: Workers run in UTC, logic.js reads the local clock, so run it on the caller's wall clock ----
function offsetMin(tz, ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new RealDate(ms)).map((x) => [x.type, x.value]));
  return Math.round((RealDate.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Runs fn (synchronously) with Date shifted so the UTC-based runtime's "local" time equals the wall clock in tz. */
function onWallClock(tz, fn) {
  // Workers' own zone is UTC (getTimezoneOffset 0); subtracting it keeps this right under Node in any zone too.
  const shift = (offsetMin(tz, RealDate.now()) + new RealDate().getTimezoneOffset()) * 60000;
  globalThis.Date = class extends RealDate {
    constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + shift); }
    static now() { return RealDate.now() + shift; }
  };
  try { return fn(); } finally { globalThis.Date = RealDate; }
}

/** epoch day + minutes (wall clock in tz) → "2026-12-04T17:00:00+05:30"; date only when there is no time. */
function isoOut(ed, min, tz) {
  if (ed == null) return null;
  if (min == null) return iso(ed);
  const wall = ed * DAY + min * 60000;
  const off = offsetMin(tz, wall - offsetMin(tz, wall) * 60000), a = Math.abs(off);
  return `${iso(ed)}T${hhmm(min)}:00${off < 0 ? '-' : '+'}${hhmm(a)}`;
}

/** CRM due ("2026-12-04" or any ISO date-time) → epoch day + minutes on the caller's wall clock. */
function dueIn(due, tz) {
  if (!due) return { dueEpochDay: null, dueMinute: null };
  const d = parseIso(due);
  if (d != null) return { dueEpochDay: d, dueMinute: null };
  const ms = RealDate.parse(due);
  if (Number.isNaN(ms)) return { dueEpochDay: null, dueMinute: null };
  const wall = ms + offsetMin(tz, ms) * 60000;
  return { dueEpochDay: Math.floor(wall / DAY), dueMinute: Math.floor((wall % DAY) / 60000) };
}

// ---- grounding: only send the model the contacts / open tasks the text is about ----
const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'my', 'and', 'with', 'on', 'in', 'at', 'it', 'task', 'one', 'that', 'this', 'from']);
const words = (s) => String(s).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w));
const skeleton = (w) => [...w].filter((c) => !'aeiouy'.includes(c)).join('');
const similar = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b.slice(0, 4)) || b.startsWith(a.slice(0, 4)))) || (skeleton(a).length >= 2 && skeleton(a) === skeleton(b));
const EDIT_WORD = /\b(change|move|reschedule|postpone|rename|edit|update|make it|push|shift|done|finished|completed?|mark|delete|remove|cancel|drop)\b/i;

function hits(textWords, s) {
  const w = words(s);
  return { n: w.filter((x) => textWords.some((t) => similar(x, t))).length, of: w.length };
}

function pickContacts(textWords, contacts) {
  return contacts
    .map((c) => ({ c, name: hits(textWords, c.name).n, company: c.company ? hits(textWords, c.company).n : 0 }))
    .filter((x) => x.name > 0)
    .map((x) => ({ ...x, score: x.name * 2 + x.company }))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CONTEXT);
}

function pickOpenTasks(text, textWords, open) {
  const editing = EDIT_WORD.test(text);
  return open
    .map((t) => ({ t, h: hits(textWords, t.title) }))
    // With an edit word any overlap counts; without one, only a task the text clearly names (it may still be a reschedule).
    .filter(({ h }) => h.n > 0 && (editing || h.n / Math.max(1, Math.min(h.of, 3)) >= 0.6))
    .sort((a, b) => b.h.n / b.h.of - a.h.n / a.h.of)
    .slice(0, MAX_CONTEXT)
    .map(({ t }) => t);
}

// ---- the call ----
async function groq(body, groqKey) {
  const ask = async (model) => {
    let r;
    try { r = await fetch(GROQ, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + groqKey }, body: JSON.stringify({ ...body, model }) }); }
    catch { return { status: 0 }; }
    return r.ok ? { status: 200, json: await r.json() } : { status: r.status, retryAfter: r.headers.get('retry-after'), text: await r.text() };
  };
  // Same as the desktop app: 120b reads dates far more reliably, 20b covers rate limits / busy moments.
  let r = await ask(PARSE_MODEL);
  if (r.status !== 200 && r.status !== 401) r = await ask(FALLBACK_MODEL);
  if (r.status === 200) return r.json.choices[0].message.content;
  if (r.status === 429) throw new ApiError(429, 'rate_limited', 'Groq rate limit hit. Retry after ' + (r.retryAfter || 'a minute') + '.');
  if (r.status === 401) throw new ApiError(502, 'upstream_auth', 'The Groq key behind this API key was rejected.');
  throw new ApiError(502, 'upstream_error', 'Groq failed' + (r.status ? ` (${r.status})` : '') + '. Try again.');
}

async function parse({ text, timezone, contacts, openTasks, lists }, groqKey) {
  const textWords = words(text);
  const people = pickContacts(textWords, contacts);
  const open = pickOpenTasks(text, textWords, openTasks).map((t) => ({ uid: String(t.id), title: t.title, listName: t.list ?? null, recurrence: 'NONE', remindBefore: null, ...dueIn(t.due, timezone), crm: t }));

  const { body, ids, lists: known } = onWallClock(timezone, () => buildParseRequest(text, open, new Date(), lists));
  if (people.length) addContacts(body, people);

  const content = await groq(body, groqKey);
  let raw;
  try { raw = JSON.parse(content).tasks || []; } catch { throw new ApiError(502, 'upstream_error', 'Groq returned something unreadable. Try again.'); }

  let ambiguous = false;
  const actions = onWallClock(timezone, () => readDrafts(content, ids, known, open, text).map((d) => {
    if (d.kind === 'DONE' || d.kind === 'DELETE') return { action: d.kind === 'DONE' ? 'complete' : 'delete', task_id: open.find((t) => t.uid === d.target).crm.id };
    if (d.kind === 'UPDATE') {
      const before = open.find((t) => t.uid === d.target), after = applyDraft(d, before, -1);
      const out = { action: 'update', task_id: before.crm.id };
      if (after.title !== before.title) out.title = after.title;
      if (after.notes && after.notes !== before.notes) out.notes = after.notes;
      if (after.dueEpochDay !== before.dueEpochDay || after.dueMinute !== before.dueMinute) out.due = isoOut(after.dueEpochDay, after.dueMinute, timezone);
      if (d.priority != null) out.priority = PRIORITY[after.priority];
      if (d.list != null) out.list = after.listName;
      if (d.recurrence != null) out.recurrence = after.recurrence.toLowerCase();
      if (d.remindBefore != null) out.remind_minutes_before = after.remindBefore;
      return out;
    }
    const t = draftToTask(d, text, -1);
    const action = {
      action: 'add', title: t.title, notes: t.notes, due: isoOut(t.dueEpochDay, t.dueMinute, timezone), priority: PRIORITY[t.priority],
      list: t.listName, recurrence: t.recurrence.toLowerCase(), remind_minutes_before: t.remindBefore, links: {},
    };
    // readDrafts drops the extra `contact` field, so find this item's raw answer by title.
    const src = raw.find((o) => o.action === 'add' && (o.title || '').trim().toLowerCase() === d.title.toLowerCase());
    const p = src && Number.isInteger(src.contact) ? people[src.contact - 1] : null;
    if (p) {
      action.links.contact_id = p.c.id;
      if (people.some((q) => q !== p && q.score === p.score)) ambiguous = true;
    }
    return action;
  }));

  return { actions, needs_review: ambiguous || actions.some((a) => a.action === 'update' || a.action === 'delete') };
}

/** Adds a Contacts block and a nullable `contact` number to the shared prompt/schema (without forking logic.js). */
function addContacts(body, people) {
  const sys = body.messages[0];
  const block = 'Contacts (n | name | company):\n' + people.map((p, i) => [i + 1, p.c.name, p.c.company].filter((x) => x != null && x !== '').join(' | ')).join('\n') + '\n';
  sys.content = sys.content.replace('Open tasks (', block + 'Open tasks (')
    + '\n- contact: n of the contact the task is about (add only), else null.';
  const item = body.response_format.json_schema.schema.properties.tasks.items;
  item.properties.contact = { type: ['integer', 'null'] };
  item.required.push('contact');
}
