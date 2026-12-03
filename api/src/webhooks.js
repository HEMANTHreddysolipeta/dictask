// Webhooks: task.created | task.updated | task.completed | task.deleted, signed with HMAC-SHA256, retried.
// Only changes made through this API fire them (the free Firebase plan has no server-side triggers for app edits).
import { ApiError, bad, sha256hex, RealDate } from './util.js';

export const EVENTS = ['task.created', 'task.updated', 'task.completed', 'task.deleted'];
const RETRY_DELAYS = [0, 1000, 5000]; // 3 attempts
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function sign(secret, t, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const urlOk = (u) => {
  try { const x = new URL(u); return x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(x.hostname)); } catch { return false; }
};

export function webhooks(fsc, uid) {
  const col = `users/${uid}/api_webhooks`;
  const pub = (id, d) => ({ id, url: d.url, events: d.events, created_at: new RealDate(d.createdAt).toISOString() });
  return {
    async create(b) {
      if (!b || typeof b !== 'object' || Array.isArray(b)) bad('Body must be a JSON object.');
      if (typeof b.url !== 'string' || !urlOk(b.url)) bad('`url` must be an https URL.');
      const events = b.events ?? EVENTS;
      if (!Array.isArray(events) || !events.length || events.some((e) => !EVENTS.includes(e))) bad(`\`events\` must be a list drawn from ${EVENTS.join(', ')}.`);
      if ((await fsc.list(col)).length >= 10) throw new ApiError(409, 'limit_reached', 'At most 10 webhooks per account.');
      const id = 'wh_' + (await sha256hex(crypto.randomUUID())).slice(0, 20);
      const secret = 'whsec_' + (await sha256hex(crypto.randomUUID() + crypto.randomUUID())).slice(0, 40);
      const data = { url: b.url, events, secret, createdAt: RealDate.now() };
      await fsc.set(`${col}/${id}`, data);
      return { ...pub(id, data), secret }; // the secret is shown once
    },
    async list() { return { webhooks: (await fsc.list(col)).map((d) => pub(d.id, d.data)) }; },
    async remove(id) {
      if (!(await fsc.get(`${col}/${id}`))) throw new ApiError(404, 'not_found', 'No webhook with that id.');
      await fsc.del(`${col}/${id}`);
      return { id, deleted: true };
    },
    /** Sends one event to every matching webhook; each gets up to 3 attempts. Never throws. */
    async deliver(type, task) {
      let hooks;
      try { hooks = (await fsc.list(col)).filter((h) => h.data.events.includes(type)); } catch (e) { console.error('webhooks list', e); return; }
      await Promise.all(hooks.map(async (h) => {
        const body = JSON.stringify({ id: 'evt_' + crypto.randomUUID().replace(/-/g, ''), type, created_at: new RealDate().toISOString(), data: { task } });
        for (let i = 0; i < RETRY_DELAYS.length; i++) {
          if (RETRY_DELAYS[i]) await sleep(RETRY_DELAYS[i]);
          try {
            const t = Math.floor(RealDate.now() / 1000);
            const r = await fetch(h.data.url, { method: 'POST', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json', 'Dictask-Event': type, 'Dictask-Signature': `t=${t},v1=${await sign(h.data.secret, t, body)}` }, body });
            if (r.ok) return;
          } catch { /* try again */ }
        }
        console.error('webhook gave up', h.id, type, h.data.url);
      }));
    },
  };
}
