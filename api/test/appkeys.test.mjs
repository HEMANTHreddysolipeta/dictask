// End to end: a signed-in user makes a key the way the app does, then uses it on the Worker; revoking stops it.
import { createHash, randomBytes } from 'node:crypto'; import fs from 'node:fs';
const EMU = process.env.EMU || '127.0.0.1:8190', B = process.env.BASE || 'http://localhost:8831';
const R = `http://${EMU}/v1/projects/dictask-hr/databases/(default)/documents`;
const jwt = (uid) => ['{"alg":"none"}', JSON.stringify({ user_id: uid, sub: uid })].map((x) => Buffer.from(x).toString('base64url')).join('.') + '.';
const S = (v) => ({ stringValue: v });
let pass = 0, fail = 0; const ok = (c, n, x) => (c ? pass++ : (fail++, console.log('FAIL', n, JSON.stringify(x))));
const fs_ = (m, p, b) => fetch(`${R}/${p}`, { method: m, headers: { Authorization: 'Bearer ' + jwt('APPUSER'), 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) });
const api = async (key, m, p, b) => { const r = await fetch(B + p, { method: m, headers: { Authorization: 'Bearer ' + key }, body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json().catch(() => null) }; };
const make = async (prefix) => {
  const key = prefix + randomBytes(24).toString('base64url'), hash = createHash('sha256').update(key).digest('hex');
  const r = await fs_('POST', `api_keys?documentId=${hash}`, { fields: { uid: S('APPUSER'), name: S('t'), prefix: S(key.slice(0, 13) + '…'), scopes: { arrayValue: { values: [S('parse'), S('tasks')] } }, tz: S('Asia/Kolkata'), createdAt: { integerValue: '1' } } });
  return { key, hash, status: r.status };
};
const live = await make('dk_live_'), test = await make('dk_test_');
ok(live.status === 200 && test.status === 200, 'keys created through the rules', [live.status, test.status]);

let r = await api(live.key, 'POST', '/v1/tasks', { title: 'From an app key' });
ok(r.s === 201 && r.j.title === 'From an app key', 'app key creates a task', r);
const tid = r.j.id;
r = await fetch(`${R}/users/APPUSER/tasks/${tid}`, { headers: { Authorization: 'Bearer ' + jwt('APPUSER') } });
ok(r.status === 200, 'task sits in the owner account');
r = await api(test.key, 'GET', '/v1/tasks'); ok(r.s === 200 && r.j.tasks.length === 0, 'test key is sandboxed', r);
r = await api(live.key, 'POST', '/v1/parse', { text: 'call Ravi tomorrow at 5' });
ok(r.s === 409 && r.j.error.code === 'no_groq_key', 'parse asks to save the Groq key first', r);
const groq = process.env.GROQ_KEY;
if (groq) {
  await fs_('PATCH', 'users/APPUSER/api_config/groq', { fields: { groqKey: S(groq) } });
  await new Promise((r) => setTimeout(r, 100));
  // the earlier 409 is not cached (only keys are), so this succeeds immediately
  r = await api(live.key, 'POST', '/v1/parse', { text: 'call Ravi tomorrow at 5 pm', timezone: 'Asia/Kolkata' });
  ok(r.s === 200 && r.j.actions[0]?.title === 'Call Ravi', 'parse works with the owner Groq key', r);
  r = await api(live.key, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_tasks_from_text', arguments: { text: 'buy milk tomorrow' } } });
  ok(r.s === 200 && !r.j.result.isError, 'mcp add_tasks_from_text with app key', r);
}
r = await api('dk_live_' + 'x'.repeat(32), 'GET', '/v1/tasks'); ok(r.s === 401, 'unknown key refused', r);
r = await fs_('DELETE', `api_keys/${live.hash}`); ok(r.status === 200, 'owner revokes');
console.log('waiting 62s for the key cache to expire...'); await new Promise((r) => setTimeout(r, 62000));
r = await api(live.key, 'GET', '/v1/tasks'); ok(r.s === 401, 'revoked key stops working', r);
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
