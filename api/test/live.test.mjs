// Live end-to-end check against the deployed API using a temporary Firebase account (deleted at the end).
// Run: GROQ_KEY=gsk_... WAV=speech.wav SA=path/to/service-account.json node test/live.test.mjs
// Everything it creates is removed afterwards.
import { createHash, randomBytes } from 'node:crypto'; import fs from 'node:fs';
import { signJwt } from 'file:///C:/Users/Hemanth%20Reddy/AndroidStudioProjects/Dictask/api/src/firestore.js';
const FB = 'AIzaSyDNPl7BkAT5f7Ulz6dFJlCgv3dF9de4f24', P = 'https://firestore.googleapis.com/v1/projects/dictask-hr/databases/(default)/documents', API = 'https://dictask-api.itshemanth01.workers.dev';
let pass = 0, fail = 0; const ok = (c, n, x) => (c ? pass++ : (fail++, console.log('FAIL', n, JSON.stringify(x)?.slice(0, 300))));
const post = (u, b, h = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body: JSON.stringify(b) });
const email = `live-check-${randomBytes(4).toString('hex')}@example.com`, password = randomBytes(12).toString('hex');
const su = await (await post(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FB}`, { email, password, returnSecureToken: true })).json();
const A = { Authorization: 'Bearer ' + su.idToken }, uid = su.localId; console.log('temp account', email);
const S = (v) => ({ stringValue: v });
const mk = async (prefix, name) => { const key = prefix + randomBytes(24).toString('base64url'), hash = createHash('sha256').update(key).digest('hex');
  const r = await post(`${P}/api_keys?documentId=${hash}`, { fields: { uid: S(uid), name: S(name), prefix: S(key.slice(0, 13) + '…'), scopes: { arrayValue: { values: [S('parse'), S('tasks')] } }, tz: S('Asia/Kolkata'), createdAt: { integerValue: String(Date.now()) } } }, A); return { key, hash, status: r.status }; };
const call = async (key, m, p, b) => { const r = await fetch(API + p, { method: m, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json().catch(() => null) }; };
try {
  const k = await mk('dk_test_', 'live check'); ok(k.status === 200, 'key created in app flow', k);
  let r = await call(k.key, 'POST', '/v1/parse', { text: 'call Ravi tomorrow at 5' }); ok(r.s === 409 && r.j.error.code === 'no_groq_key', 'parse before saving groq key gives a clear 409', r);
  const groq = process.env.GROQ_KEY;
  await fetch(`${P}/users/${uid}/api_config/groq?updateMask.fieldPaths=groqKey`, { method: 'PATCH', headers: { ...A, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { groqKey: S(groq) } }) });
  r = await call(k.key, 'POST', '/v1/parse', { text: 'Call Ravi from Acme tomorrow at 5 pm, and move the Acme proposal to Friday and make it urgent', timezone: 'Asia/Kolkata', context: { contacts: [{ id: 'c_812', name: 'Ravi Kumar', company: 'Acme' }], open_tasks: [{ id: 't_55', title: 'Send Acme proposal', due: '2026-12-03' }], lists: ['Sales'] } });
  ok(r.s === 200 && r.j.actions.some((a) => a.action === 'add' && a.links.contact_id === 'c_812') && r.j.actions.some((a) => a.action === 'update' && a.task_id === 't_55') && r.j.needs_review, 'parse with contacts + open tasks', r);
  r = await call(k.key, 'POST', '/v1/parse', { text: 'Remind me to pay rent on the 1st of every month' }); ok(r.s === 200 && r.j.actions[0]?.recurrence === 'monthly', 'recurring phrase', r);
  r = await call(k.key, 'POST', '/v1/parse', { text: 'hello how are you' }); ok(r.s === 200 && r.j.actions.length === 0, 'small talk gives no actions', r);
  r = await call(k.key, 'POST', '/v1/parse?apply=true', { text: 'Add buy milk tomorrow and call the bank on Monday at 11', timezone: 'Asia/Kolkata' }); ok(r.s === 200 && r.j.applied.filter((x) => x.task).length === 2, 'parse + apply', r);
  const milk = r.j.applied.find((x) => x.task?.title.toLowerCase().includes('milk'))?.task;
  r = await call(k.key, 'POST', '/v1/parse?apply=true', { text: 'mark buy milk as done' }); ok(r.s === 200 && r.j.applied[0]?.action === 'complete' && r.j.applied[0].task.id === milk?.id && r.j.applied[0].task.done, 'apply completes an existing task by words', r);
  // audio
  const wav = process.env.WAV; if (wav) { const fd = new FormData(); fd.append('audio', new Blob([fs.readFileSync(wav)], { type: 'audio/wav' }), 'say.wav'); fd.append('timezone', 'Asia/Kolkata'); fd.append('language', 'auto'); fd.append('context', JSON.stringify({ contacts: [{ id: 'c_812', name: 'Ravi Kumar', company: 'Acme' }] }));
    const ar = await fetch(API + '/v1/parse', { method: 'POST', headers: { Authorization: 'Bearer ' + k.key }, body: fd }); const aj = await ar.json(); ok(ar.status === 200 && /ravi/i.test(aj.transcript) && aj.actions[0]?.action === 'add', 'audio parse', aj); console.log('  transcript:', aj.transcript); }
  r = await call(k.key, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_tasks_from_text', arguments: { text: 'water the plants on Sunday evening' } } }); ok(r.s === 200 && !r.j.result.isError && JSON.parse(r.j.result.content[0].text).applied[0].task, 'mcp add_tasks_from_text', r);
  r = await call(k.key, 'POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_tasks', arguments: { done: false } } }); ok(JSON.parse(r.j.result.content[0].text).tasks.length >= 2, 'mcp list_tasks', r);
  r = await call(k.key, 'GET', '/v1/tasks?limit=200'); ok(r.s === 200 && r.j.tasks.length >= 3, 'list tasks', r);
  r = await call(k.key.slice(0, -2) + 'xx', 'GET', '/v1/tasks'); ok(r.s === 401, 'tampered key refused', r);
  r = await call(k.key, 'POST', '/v1/tasks', { title: 'x'.repeat(201) }); ok(r.s === 400, 'title too long refused', r);
  r = await fetch(API + '/v1/tasks', { method: 'POST', headers: { Authorization: 'Bearer ' + k.key }, body: JSON.stringify({ title: 'y', notes: 'z'.repeat(300000) }) }); ok(r.status === 413, 'oversized body refused', r.status);
  await fetch(`${P}/api_keys/${k.hash}`, { method: 'DELETE', headers: A });
} finally {
  // clean up everything this test created
  const sa = JSON.parse(fs.readFileSync(process.env.SA, 'utf8'));
  const t = (await (await fetch(sa.token_uri, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await signJwt(sa) }) })).json()).access_token;
  let removed = 0;
  for (const col of [`users/test-${uid}/tasks`, `users/test-${uid}/api_links`, `users/${uid}/api_config`, `users/${uid}/tasks`]) {
    const l = await (await fetch(`${P}/${col}?pageSize=100`, { headers: { Authorization: 'Bearer ' + t } })).json();
    for (const d of l.documents || []) { await fetch(`https://firestore.googleapis.com/v1/${d.name}`, { method: 'DELETE', headers: { Authorization: 'Bearer ' + t } }); removed++; }
  }
  const del = await post(`https://identitytoolkit.googleapis.com/v1/accounts:delete?key=${FB}`, { idToken: su.idToken });
  console.log(`cleanup: ${removed} test docs removed, temp account deleted (${del.status})`);
}
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
