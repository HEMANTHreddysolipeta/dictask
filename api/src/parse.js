// Text (or audio) → task actions. Stateless: it never writes anything. Rules come from the desktop app's logic.js.
import { buildParseRequest, readDrafts, draftToTask, applyDraft, namesIn } from '../../desktop/src/logic.js';
import { ApiError, bad, checkTimezone, onWallClock, isoOut, dueIn } from './util.js';

const GROQ = 'https://api.groq.com/openai/v1';
const PARSE_MODEL = 'openai/gpt-oss-120b';
const FALLBACK_MODEL = 'openai/gpt-oss-20b';
export const MAX_TEXT = 2000, MAX_ITEMS = 200, MAX_CONTEXT = 10, MAX_AUDIO = 10 * 1024 * 1024;
const PRIORITY = ['none', 'low', 'medium', 'high'];
const SILENCE = new Set(['thank you', 'thanks', 'thank you very much', 'thanks for watching', 'thank you for watching', 'you', 'bye', 'okay', 'ok', 'so', 'hmm', 'uh', 'um', 'the', 'a', 'and', 'i', 'yeah', 'oh', 'please subscribe', 'subtitles by the amara.org community']);

// ---- input ----
/** Validates a parse request body (already JSON). `text` may be empty only when audio will supply it. */
export function validate(b, { needText = true } = {}) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) bad('Body must be a JSON object.');
  const text = typeof b.text === 'string' ? b.text.trim() : '';
  if (needText && !text) bad('`text` is required.');
  if (text.length > MAX_TEXT) bad(`\`text\` is over ${MAX_TEXT} characters.`);
  const timezone = b.timezone == null ? null : checkTimezone(b.timezone);
  const c = b.context ?? {};
  if (typeof c !== 'object' || Array.isArray(c)) bad('`context` must be an object.');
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

// ---- Groq ----
async function groqChat(body, groqKey) {
  const ask = async (model) => {
    let r;
    try { r = await fetch(GROQ + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + groqKey }, body: JSON.stringify({ ...body, model }) }); }
    catch { return { status: 0 }; }
    return r.ok ? { status: 200, json: await r.json() } : { status: r.status, retryAfter: r.headers.get('retry-after') };
  };
  // Same as the desktop app: 120b reads dates far more reliably, 20b covers rate limits / busy moments.
  let r = await ask(PARSE_MODEL);
  if (r.status !== 200 && r.status !== 401) r = await ask(FALLBACK_MODEL);
  if (r.status === 200) return r.json.choices[0].message.content;
  if (r.status === 429) throw new ApiError(429, 'rate_limited', 'Groq rate limit hit. Retry after ' + (r.retryAfter || 'a minute') + '.');
  if (r.status === 401) throw new ApiError(502, 'upstream_auth', 'The Groq key behind this API key was rejected.');
  throw new ApiError(502, 'upstream_error', 'Groq failed' + (r.status ? ` (${r.status})` : '') + '. Try again.');
}

/** Speech → English text. Non-English (or "auto") uses Whisper's translate mode, like the desktop app. */
export async function transcribe(file, language, groqKey, hints = []) {
  const translate = language !== 'en';
  const vocab = [...new Set(hints.map((w) => w.trim()).filter(Boolean))].join(', ').slice(0, 500);
  const form = new FormData();
  form.append('model', 'whisper-large-v3');
  form.append('response_format', 'json');
  form.append('temperature', '0');
  form.append('prompt', 'To-do list: remind me to call, buy, pay, email, meeting tomorrow at 5 pm, next Monday.' + (vocab ? ` Words I use: ${vocab}.` : ''));
  if (!translate) form.append('language', language);
  form.append('file', file, file.name || 'audio.webm');
  let r;
  try { r = await fetch(GROQ + (translate ? '/audio/translations' : '/audio/transcriptions'), { method: 'POST', headers: { Authorization: 'Bearer ' + groqKey }, body: form }); }
  catch { throw new ApiError(502, 'upstream_error', 'Groq could not be reached.'); }
  if (r.status === 429) throw new ApiError(429, 'rate_limited', 'Groq rate limit hit. Retry after ' + (r.headers.get('retry-after') || 'a minute') + '.');
  if (r.status === 401) throw new ApiError(502, 'upstream_auth', 'The Groq key behind this API key was rejected.');
  if (!r.ok) throw new ApiError(r.status === 400 ? 400 : 502, r.status === 400 ? 'invalid_audio' : 'upstream_error', r.status === 400 ? 'Groq could not read that audio. Send wav, mp3, m4a, webm or ogg.' : `Groq failed (${r.status}).`);
  const text = ((await r.json()).text || '').trim();
  return SILENCE.has(text.toLowerCase().replace(/^[\s.!,]+|[\s.!,]+$/g, '')) ? '' : text;
}

export const hintsFrom = ({ contacts = [], openTasks = [] }) => [...contacts.flatMap((c) => [c.name, c.company]).filter(Boolean), ...namesIn(openTasks.map((t) => t.title))];

// ---- the parse itself ----
export async function parseText({ text, timezone, contacts, openTasks, lists }, groqKey) {
  const textWords = words(text);
  const people = pickContacts(textWords, contacts);
  const open = pickOpenTasks(text, textWords, openTasks).map((t) => ({ uid: String(t.id), title: t.title, listName: t.list ?? null, recurrence: 'NONE', remindBefore: null, ...(dueIn(t.due, timezone) ?? { dueEpochDay: null, dueMinute: null }), crm: t }));

  const { body, ids, lists: known } = onWallClock(timezone, () => buildParseRequest(text, open, new Date(), lists));
  if (people.length) addContacts(body, people);

  const content = await groqChat(body, groqKey);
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
