// Tasks in Firestore users/{uid}/tasks (the same documents the phone and desktop apps sync).
// CRM extras (external_id, metadata) live in users/{uid}/api_links/{taskId}, so the apps never overwrite them.
import { firstNotPast, nextOf, newUid, today, sortTasks } from '../../desktop/src/logic.js';
import { ApiError, bad, onWallClock, isoOut, dueIn, sha256hex, RealDate } from './util.js';
import { parseText } from './parse.js';

const PRI = ['none', 'low', 'medium', 'high'];
const RECS = ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'];
const KEYS = ['title', 'notes', 'due', 'priority', 'list', 'recurrence', 'remind_minutes_before', 'done', 'external_id', 'metadata'];
const iso8601 = (ms) => (ms ? new RealDate(ms).toISOString() : null);

function toApi(id, f, link, tz) {
  let metadata = null;
  try { metadata = link?.metadata ? JSON.parse(link.metadata) : null; } catch { /* keep null */ }
  return {
    id, title: f.title ?? '', notes: f.notes ?? '', due: isoOut(f.dueEpochDay ?? null, f.dueMinute ?? null, tz),
    priority: PRI[f.priority ?? 0] ?? 'none', list: f.listName ?? null, recurrence: String(f.recurrence || 'NONE').toLowerCase(),
    remind_minutes_before: f.remindBefore ?? null, done: !!f.done, completed_at: iso8601(f.completedAt),
    created_at: iso8601(f.createdAt), updated_at: iso8601(f.updatedAt), external_id: link?.externalId ?? null, metadata,
  };
}

/** Request body → the app's Firestore fields (partial) + CRM link fields. Strict: unknown keys are rejected. */
function readBody(b, tz, creating) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) bad('Body must be a JSON object.');
  for (const k of Object.keys(b)) if (!KEYS.includes(k)) bad(`Unknown field \`${k}\`. Allowed: ${KEYS.join(', ')}.`);
  const f = {}, link = {};
  if ('title' in b || creating) {
    if (typeof b.title !== 'string' || !b.title.trim()) bad('`title` must be a non-empty string.');
    if (b.title.length > 200) bad('`title` is over 200 characters.');
    f.title = b.title.trim();
  }
  if ('notes' in b) {
    if (b.notes != null && typeof b.notes !== 'string') bad('`notes` must be a string.');
    if ((b.notes || '').length > 2000) bad('`notes` is over 2000 characters.');
    f.notes = (b.notes || '').trim();
  }
  if ('due' in b) {
    const d = dueIn(b.due, tz);
    if (!d) bad('`due` must be YYYY-MM-DD or an ISO 8601 date-time.');
    Object.assign(f, d);
  }
  if ('priority' in b) {
    const p = PRI.indexOf(b.priority);
    if (p < 0) bad('`priority` must be none, low, medium or high.');
    f.priority = p;
  }
  if ('list' in b) {
    if (b.list != null && (typeof b.list !== 'string' || b.list.length > 60)) bad('`list` must be a string up to 60 characters, or null.');
    f.listName = (b.list || '').trim() || null;
  }
  if ('recurrence' in b) {
    if (!RECS.includes(b.recurrence)) bad(`\`recurrence\` must be one of ${RECS.join(', ')}.`);
    f.recurrence = b.recurrence.toUpperCase();
  }
  if ('remind_minutes_before' in b) {
    const r = b.remind_minutes_before;
    if (r != null && (!Number.isInteger(r) || r < 0 || r > 10080)) bad('`remind_minutes_before` must be an integer from 0 to 10080, or null.');
    f.remindBefore = r;
  }
  if ('done' in b) {
    if (typeof b.done !== 'boolean') bad('`done` must be true or false.');
    link.done = b.done;
  }
  if ('external_id' in b) {
    if (b.external_id != null && (typeof b.external_id !== 'string' || !b.external_id || b.external_id.length > 200)) bad('`external_id` must be a string up to 200 characters, or null.');
    link.externalId = b.external_id;
  }
  if ('metadata' in b) {
    if (b.metadata != null && (typeof b.metadata !== 'object' || Array.isArray(b.metadata))) bad('`metadata` must be an object, or null.');
    const s = b.metadata == null ? null : JSON.stringify(b.metadata);
    if (s && s.length > 4096) bad('`metadata` is over 4 KB.');
    link.metadata = s;
  }
  return { f, link };
}

/** Repeating tasks keep their date from going stale, and a reminder only makes sense with a time (same as the apps). */
function settle(t) {
  return onWallClock(t.tz, () => {
    const out = { ...t.f };
    if (out.dueEpochDay != null && out.recurrence && out.recurrence !== 'NONE') out.dueEpochDay = firstNotPast(out.recurrence, out.dueEpochDay, out.dueMinute ?? null);
    if (out.dueMinute == null) out.remindBefore = null;
    return out;
  });
}

export function repo(env, fsc, key, tz, emit = () => {}) {
  const uid = key.uid, T = `users/${uid}/tasks`, L = `users/${uid}/api_links`;
  const linkOf = async (id) => (await fsc.get(`${L}/${id}`))?.data ?? null;

  async function find(id) {
    const d = await fsc.get(`${T}/${encodeURIComponent(id)}`);
    return d ? { id: d.id, f: d.data, link: await linkOf(d.id) } : null;
  }
  const must = async (id) => (await find(id)) ?? (() => { throw new ApiError(404, 'not_found', 'No task with that id.'); })();
  const out = (x) => toApi(x.id, x.f, x.link, tz);

  async function writeLink(id, link, prev) {
    if (!('externalId' in link) && !('metadata' in link)) return prev;
    const next = { externalId: 'externalId' in link ? link.externalId : prev?.externalId ?? null, metadata: 'metadata' in link ? link.metadata : prev?.metadata ?? null };
    if (next.externalId == null && next.metadata == null) { if (prev) await fsc.del(`${L}/${id}`); return null; }
    await fsc.set(`${L}/${id}`, next);
    return next;
  }

  async function byExternal(ext) {
    for (const l of await fsc.whereEq(L, 'externalId', ext)) {
      const t = await fsc.get(`${T}/${l.id}`);
      if (t) return { id: t.id, f: t.data, link: l.data };
      await fsc.del(`${L}/${l.id}`); // the task was deleted in an app: drop the stale link
    }
    return null;
  }

  const api = {
    async create(body, idemKey) {
      const { f, link } = readBody(body, tz, true);
      if (link.done) bad('Create tasks open; complete them with PATCH or POST /v1/tasks/{id}/complete.');
      if (link.externalId && (await byExternal(link.externalId))) throw new ApiError(409, 'external_id_exists', 'A task with this external_id already exists.');
      const now = RealDate.now();
      const data = {
        title: '', notes: '', dueEpochDay: null, dueMinute: null, priority: 0, listName: null, recurrence: 'NONE', remindBefore: null,
        done: false, completedAt: null, createdAt: now, spokenText: null, updatedAt: now, ...settle({ f, tz }),
      };
      const id = idemKey ? (await sha256hex(`${uid}:${idemKey}`)).slice(0, 32) : newUid();
      if (!(await fsc.create(T, id, data))) { // same Idempotency-Key as an earlier request: return what that one made
        return { task: out(await must(id)), replay: true };
      }
      const l = await writeLink(id, link, null);
      const task = toApi(id, data, l, tz);
      emit('task.created', task);
      return { task, replay: false };
    },

    async get(id) { return out(await must(id)); },

    async list(q) {
      const [docs, links] = await Promise.all([fsc.list(T), fsc.list(L)]);
      const byId = new Map(links.map((l) => [l.id, l.data]));
      let rows = docs.map((d) => ({ id: d.id, f: d.data, link: byId.get(d.id) ?? null }));
      if (q.done != null) rows = rows.filter((r) => !!r.f.done === q.done);
      if (q.list) rows = rows.filter((r) => (r.f.listName || '').toLowerCase() === q.list.toLowerCase());
      if (q.external_id) rows = rows.filter((r) => r.link?.externalId === q.external_id);
      const wall = (r) => (r.f.dueEpochDay == null ? null : r.f.dueEpochDay * 1440 + (r.f.dueMinute ?? 0));
      const bound = (s, name) => { const d = dueIn(s, tz); if (!d || d.dueEpochDay == null) bad(`\`${name}\` must be YYYY-MM-DD or an ISO 8601 date-time.`); return d.dueEpochDay * 1440 + (d.dueMinute ?? 0); };
      if (q.due_before) { const b = bound(q.due_before, 'due_before'); rows = rows.filter((r) => wall(r) != null && wall(r) < b); }
      if (q.due_after) { const a = bound(q.due_after, 'due_after'); rows = rows.filter((r) => wall(r) != null && wall(r) >= a); }
      if (q.updated_since) { const ms = RealDate.parse(q.updated_since); if (Number.isNaN(ms)) bad('`updated_since` must be an ISO 8601 date-time.'); rows = rows.filter((r) => (r.f.updatedAt ?? 0) > ms); }
      const sorted = sortTasks(rows.map((r) => ({ ...r.f, uid: r.id, _r: r }))).map((x) => x._r);
      const limit = Math.min(Math.max(q.limit || 50, 1), 200), start = Math.max(q.cursor || 0, 0);
      return { tasks: sorted.slice(start, start + limit).map(out), next_cursor: start + limit < sorted.length ? String(start + limit) : null };
    },

    async patch(id, body) {
      const cur = await must(id);
      const { f, link } = readBody(body, tz, false);
      const wasDone = !!cur.f.done;
      const merged = { ...cur.f, ...f };
      // a changed date or recurrence is settled so a repeating task never sits in the past (same as the apps)
      if ((f.recurrence || 'dueEpochDay' in f) && merged.dueEpochDay != null && merged.recurrence && merged.recurrence !== 'NONE') {
        merged.dueEpochDay = onWallClock(tz, () => firstNotPast(merged.recurrence, merged.dueEpochDay, merged.dueMinute ?? null));
      }
      if (merged.dueMinute == null) merged.remindBefore = null;
      merged.updatedAt = RealDate.now();
      let next = null;
      if (link.done === true && !wasDone) next = completion(merged, tz);
      if (link.done === false && wasDone) { merged.done = false; merged.completedAt = null; }
      await fsc.set(`${T}/${id}`, { ...merged });
      const l = await writeLink(id, link, cur.link);
      const task = toApi(id, merged, l, tz);
      if (next) { await fsc.set(`${T}/${next.id}`, next.data); }
      emit(link.done === true && !wasDone ? 'task.completed' : 'task.updated', task);
      if (next) emit('task.created', toApi(next.id, next.data, null, tz));
      return { task, next_task: next ? toApi(next.id, next.data, null, tz) : null };
    },

    async complete(id) { return api.patch(id, { done: true }); },

    async remove(id) {
      const cur = await must(id);
      await fsc.del(`${T}/${id}`);
      if (cur.link) await fsc.del(`${L}/${id}`);
      emit('task.deleted', out(cur));
      return { id, deleted: true };
    },
  };
  return api;
}

/** Marks `t` done (in place) and returns the next occurrence if it repeats, exactly like ticking it in the apps. */
function completion(t, tz) {
  t.done = true; t.completedAt = RealDate.now();
  if (!t.recurrence || t.recurrence === 'NONE') return null;
  const nextDay = onWallClock(tz, () => firstNotPast(t.recurrence, nextOf(t.recurrence, t.dueEpochDay ?? today()), t.dueMinute ?? null));
  const now = RealDate.now();
  return { id: newUid(), data: { ...t, done: false, completedAt: null, createdAt: now, updatedAt: now, dueEpochDay: nextDay } };
}

/** Text → actions, then carried out on this account's real tasks (open tasks are loaded automatically as context). */
export async function parseAndApply(r, input, groqKey) {
  const open = (await r.list({ done: false, limit: 200 })).tasks.map((t) => ({ id: t.id, title: t.title, due: t.due, list: t.list }));
  const parsed = await parseText({ ...input, openTasks: open }, groqKey);
  const applied = [];
  for (const a of parsed.actions) {
    try {
      if (a.action === 'add') {
        const { action, links, ...fields } = a;
        const body = { ...fields };
        if (links?.contact_id != null) body.metadata = { contact_id: links.contact_id };
        applied.push({ action: 'add', task: (await r.create(body)).task });
      } else if (a.action === 'update') {
        const { action, task_id, ...fields } = a;
        applied.push({ action: 'update', task: (await r.patch(task_id, fields)).task });
      } else if (a.action === 'complete') applied.push({ action: 'complete', task: (await r.complete(a.task_id)).task });
      else applied.push({ action: 'delete', ...(await r.remove(a.task_id)) });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      applied.push({ action: a.action, task_id: a.task_id ?? null, error: { code: e.code, message: e.message } });
    }
  }
  return { ...parsed, applied };
}
