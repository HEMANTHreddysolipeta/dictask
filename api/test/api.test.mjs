// Integration test: node test/api.test.mjs  (needs `wrangler dev` + the Firestore emulator; see api/README.md)
import fs from 'node:fs'; import http from 'node:http'; import { createHmac } from 'node:crypto';
const B = process.env.BASE || 'http://localhost:8821', root = new URL('..', import.meta.url);
const LIVE = process.env.KEY_A || fs.readFileSync(new URL('.testkey', root), 'utf8').trim(), TEST = process.env.KEY_B || fs.readFileSync(new URL('.testkey2', root), 'utf8').trim();
let pass = 0, fail = 0;
const ok = (c, name, extra) => { c ? pass++ : (fail++, console.log('FAIL', name, extra ?? '')); };
const call = async (method, path, body, key = LIVE, headers = {}) => {
  const r = await fetch(B + path, { method, headers: { Authorization: 'Bearer ' + key, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { s: r.status, j, h: r.headers };
};

if (process.env.EMU) await fetch('http://' + process.env.EMU + '/emulator/v1/projects/dictask-hr/databases/(default)/documents', { method: 'DELETE' });
// -- webhook receiver
const got = [];
const srv = http.createServer((q, s) => { let d = ''; q.on('data', (c) => (d += c)); q.on('end', () => { got.push({ h: q.headers, d }); s.end('ok'); }); }).listen(9911);

// create + validation
let r = await call('POST', '/v1/tasks', { title: 'Send quote', due: '2026-12-10T18:00:00+05:30', priority: 'high', list: 'Sales', remind_minutes_before: 15, external_id: 'crm-9', metadata: { deal: 9 } });
ok(r.s === 201 && r.j.due === '2026-12-10T18:00:00+05:30' && r.j.priority === 'high' && r.j.external_id === 'crm-9' && r.j.metadata.deal === 9, 'create', r);
const id = r.j.id;
r = await call('POST', '/v1/tasks', { title: 'dup', external_id: 'crm-9' }); ok(r.s === 409 && r.j.error.code === 'external_id_exists', 'dup external', r);
r = await call('POST', '/v1/tasks', { title: '' }); ok(r.s === 400, 'empty title', r);
r = await call('POST', '/v1/tasks', { title: 'x', color: 'red' }); ok(r.s === 400 && /Unknown field/.test(r.j.error.message), 'unknown field', r);
r = await call('POST', '/v1/tasks', { title: 'x', due: 'tomorrow' }); ok(r.s === 400, 'bad due', r);
r = await call('POST', '/v1/tasks', { title: 'x', due: '2026-02-30' }); ok(r.s === 400, 'impossible date', r);
r = await call('POST', '/v1/tasks', { title: 'x', priority: 'urgent' }); ok(r.s === 400, 'bad priority', r);

// idempotency
const a = await call('POST', '/v1/tasks', { title: 'Once' }, LIVE, { 'Idempotency-Key': 'abc-1' });
const b = await call('POST', '/v1/tasks', { title: 'Once' }, LIVE, { 'Idempotency-Key': 'abc-1' });
ok(a.s === 201 && b.s === 200 && a.j.id === b.j.id && b.h.get('idempotent-replay') === 'true', 'idempotency', [a.s, b.s]);

// get / list / filters
r = await call('GET', '/v1/tasks/' + id); ok(r.s === 200 && r.j.title === 'Send quote', 'get', r);
r = await call('GET', '/v1/tasks/nope'); ok(r.s === 404, 'get 404', r);
r = await call('GET', '/v1/tasks?external_id=crm-9'); ok(r.j.tasks.length === 1 && r.j.tasks[0].id === id, 'filter external', r);
r = await call('GET', '/v1/tasks?list=sales&done=false'); ok(r.j.tasks.length === 1, 'filter list', r);
r = await call('GET', '/v1/tasks?due_before=2026-12-11&due_after=2026-12-10'); ok(r.j.tasks.length === 1, 'filter due', r);
r = await call('GET', '/v1/tasks?limit=1'); ok(r.j.tasks.length === 1 && r.j.next_cursor === '1', 'paging', r);
r = await call('GET', '/v1/tasks?limit=1&cursor=' + r.j.next_cursor); ok(r.j.tasks.length === 1, 'paging 2', r);

// webhooks
const HOOKS = !process.env.SKIP_HOOK;
r = await call('POST', '/v1/webhooks', { url: 'ftp://x' }); ok(r.s === 400, 'webhook bad url', r);
r = await call('POST', '/v1/webhooks', { url: 'http://127.0.0.1:9911/hook', events: ['task.updated', 'task.completed', 'task.created', 'task.deleted'] });
ok(r.s === 201 && r.j.secret?.startsWith('whsec_'), 'webhook create', r);
const hook = r.j;
r = await call('GET', '/v1/webhooks'); ok(r.j.webhooks.length === 1 && !('secret' in r.j.webhooks[0]), 'webhook list hides secret', r);

// patch / complete / recurring
r = await call('PATCH', '/v1/tasks/' + id, { title: 'Send final quote', notes: 'v2', due: null, external_id: null });
ok(r.s === 200 && r.j.title === 'Send final quote' && r.j.due === null && r.j.external_id === null && r.j.metadata.deal === 9 && r.j.remind_minutes_before === null, 'patch', r);
r = await call('POST', '/v1/tasks', { title: 'Standup', due: '2026-12-03T10:00:00+05:30', recurrence: 'daily' });
const rec = r.j; ok(r.s === 201 && rec.recurrence === 'daily', 'recurring create', r);
r = await call('POST', `/v1/tasks/${rec.id}/complete`);
ok(r.s === 200 && r.j.done === true && r.j.completed_at, 'complete', r);
r = await call('GET', '/v1/tasks?done=false'); const next = r.j.tasks.find((t) => t.title === 'Standup');
ok(next && next.id !== rec.id && next.due > rec.due && next.recurrence === 'daily', 'next occurrence', r.j.tasks);
r = await call('PATCH', '/v1/tasks/' + rec.id, { done: false }); ok(r.j.done === false && r.j.completed_at === null, 'reopen', r);
r = await call('DELETE', '/v1/tasks/' + id); ok(r.s === 200 && r.j.deleted, 'delete', r);
r = await call('GET', '/v1/tasks/' + id); ok(r.s === 404, 'deleted gone', r);
r = await call('POST', '/v1/tasks', { title: 'Reuse id', external_id: 'crm-9' }); ok(r.s === 201, 'external_id freed after delete', r);

// webhook deliveries (only when this machine can receive them)
if (HOOKS) {
await new Promise((r) => setTimeout(r, 2500));
const types = got.map((g) => JSON.parse(g.d).type);
ok(['task.created', 'task.updated', 'task.completed', 'task.deleted'].every((t) => types.includes(t)), 'webhook types', types);
const g = got.find((x) => JSON.parse(x.d).type === 'task.completed');
const [tp, vp] = g.h['dictask-signature'].split(','); const t = tp.slice(2), sig = vp.slice(3);
ok(sig === createHmac('sha256', hook.secret).update(`${t}.${g.d}`).digest('hex'), 'webhook signature');
}
r = await call('DELETE', '/v1/webhooks/' + hook.id); ok(r.s === 200, 'webhook delete', r);

// isolation + auth
if (!process.env.SKIP_ISO) { r = await call('GET', '/v1/tasks', null, TEST); ok(r.s === 200 && r.j.tasks.length === 0, 'test key is isolated', r); }
r = await call('GET', '/v1/tasks', null, 'dk_live_nope'); ok(r.s === 401, 'bad key', r);
r = await fetch(B + '/v1/tasks'); ok(r.status === 401, 'no key');
r = await fetch(B + '/v1/tasks', { method: 'OPTIONS' }); ok(r.status === 204 && r.headers.get('access-control-allow-origin') === '*', 'cors');

// MCP
const rpc = (method, params, id = 1) => call('POST', '/mcp', { jsonrpc: '2.0', id, method, params });
r = await rpc('initialize', { protocolVersion: '2025-06-18' }); ok(r.j.result.serverInfo.name === 'dictask', 'mcp init', r);
r = await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }); ok(r.s === 202, 'mcp notification', r);
r = await rpc('tools/list'); ok(r.j.result.tools.length === 5, 'mcp tools', r);
r = await rpc('tools/call', { name: 'list_tasks', arguments: { done: false } }); ok(!r.j.result.isError && JSON.parse(r.j.result.content[0].text).tasks.length >= 2, 'mcp list', r);
r = await rpc('tools/call', { name: 'update_task', arguments: { task_id: rec.id, priority: 'low' } }); ok(JSON.parse(r.j.result.content[0].text).priority === 'low', 'mcp update', r);
r = await rpc('tools/call', { name: 'complete_task', arguments: { task_id: 'zzz' } }); ok(r.j.result.isError === true, 'mcp error', r);
r = await rpc('nope'); ok(r.j.error.code === -32601, 'mcp unknown method', r);

// docs
r = await fetch(B + '/'); ok(r.status === 200 && (await r.text()).includes('Dictask API'), 'docs page');
r = await fetch(B + '/openapi.json'); const o = await r.json(); ok(o.openapi === '3.1.0' && o.paths['/v1/tasks'], 'openapi');
r = await fetch(B + '/dictask-mic.js'); const js = await r.text(); ok(js.includes('customElements.define') && js.includes(B + '/v1/parse'), 'mic component');
try { new Function(js.replace('class DictaskMic extends HTMLElement', 'class DictaskMic').replace(/customElements.define\([^)]*\);/, '')); } catch (e) { ok(false, 'mic js parses', e.message); }

// parse + apply (live Groq)
if (!process.env.NO_GROQ) {
  r = await call('POST', '/v1/parse?apply=true', { text: 'Add a task to call the plumber tomorrow at 4 pm and mark standup as done', timezone: 'Asia/Kolkata' });
  ok(r.s === 200 && r.j.applied?.some((x) => x.action === 'add' && x.task?.title.toLowerCase().includes('plumber')), 'parse apply add', r.j);
  console.log('apply result:', JSON.stringify(r.j.applied?.map((x) => [x.action, x.task?.title ?? x.error ?? x.task_id, x.task?.due])));
  r = await rpc('tools/call', { name: 'add_tasks_from_text', arguments: { text: 'buy groceries on Saturday' } });
  ok(!r.j.result.isError && JSON.parse(r.j.result.content[0].text).applied[0].task.title, 'mcp add from text', r.j);
}
srv.close(); console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
