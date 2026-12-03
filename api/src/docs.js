// Docs page, OpenAPI spec, and the drop-in <dictask-mic> web component. All served by the Worker itself.

export const micScript = (origin = '') => `// <dictask-mic>: hold to talk, release to send. Fires "dictask-result" with { transcript, actions, needs_review }.
// Attributes: endpoint (default ${origin}/v1/parse), api-key, timezone, language (en | auto), context-url.
// WARNING: an api-key in page source is public. Use a dk_test_ key for demos, or point "endpoint" at your own server that adds the key.
class DictaskMic extends HTMLElement {
  connectedCallback() {
    this.attachShadow({ mode: 'open' }).innerHTML = '<style>button{font:inherit;padding:.6em 1.1em;border:0;border-radius:999px;background:#2563eb;color:#fff;cursor:pointer}button.rec{background:#dc2626}button:disabled{opacity:.6}small{margin-left:.6em;color:#666}</style><button part="button">Hold to talk</button><small></small>';
    this.btn = this.shadowRoot.querySelector('button'); this.msg = this.shadowRoot.querySelector('small');
    const start = (e) => { e.preventDefault(); this.start(); }, stop = () => this.stop();
    this.btn.addEventListener('pointerdown', start); this.btn.addEventListener('pointerup', stop); this.btn.addEventListener('pointerleave', stop);
    this.btn.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) start(e); });
    this.btn.addEventListener('keyup', (e) => { if (e.key === ' ' || e.key === 'Enter') stop(); });
  }
  say(t) { this.msg.textContent = t; }
  async start() {
    if (this.rec) return;
    try { this.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { this.say('Microphone blocked.'); return; }
    this.chunks = []; this.rec = new MediaRecorder(this.stream);
    this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.rec.onstop = () => this.send();
    this.rec.start(); this.btn.classList.add('rec'); this.say('Listening...');
  }
  stop() {
    if (this.rec && this.rec.state === 'recording') { this.rec.stop(); this.stream.getTracks().forEach((t) => t.stop()); this.btn.classList.remove('rec'); }
  }
  async send() {
    const blob = new Blob(this.chunks, { type: this.rec.mimeType || 'audio/webm' }); this.rec = null;
    if (blob.size < 1500) { this.say('Too short.'); return; }
    this.btn.disabled = true; this.say('Thinking...');
    try {
      const form = new FormData();
      form.append('audio', blob, 'speech.webm');
      form.append('timezone', this.getAttribute('timezone') || Intl.DateTimeFormat().resolvedOptions().timeZone);
      form.append('language', this.getAttribute('language') || 'en');
      const ctxUrl = this.getAttribute('context-url');
      if (ctxUrl) form.append('context', JSON.stringify(await (await fetch(ctxUrl)).json()));
      const key = this.getAttribute('api-key');
      const r = await fetch(this.getAttribute('endpoint') || '${origin}/v1/parse', { method: 'POST', headers: key ? { Authorization: 'Bearer ' + key } : {}, body: form });
      const j = await r.json();
      if (!r.ok) throw new Error((j.error && j.error.message) || 'Request failed');
      this.say(j.transcript ? '"' + j.transcript + '"' : 'Nothing heard.');
      this.dispatchEvent(new CustomEvent('dictask-result', { detail: j, bubbles: true, composed: true }));
    } catch (e) { this.say(e.message); this.dispatchEvent(new CustomEvent('dictask-error', { detail: e, bubbles: true, composed: true })); }
    this.btn.disabled = false;
  }
}
customElements.define('dictask-mic', DictaskMic);
`;

const S = (type, extra = {}) => ({ type, ...extra });
const Task = {
  type: 'object',
  properties: {
    id: S('string'), title: S('string'), notes: S('string'), due: S(['string', 'null'], { description: 'YYYY-MM-DD, or ISO 8601 with offset in the request timezone' }),
    priority: { enum: ['none', 'low', 'medium', 'high'] }, list: S(['string', 'null']),
    recurrence: { enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'] }, remind_minutes_before: S(['integer', 'null']),
    done: S('boolean'), completed_at: S(['string', 'null']), created_at: S('string'), updated_at: S('string'),
    external_id: S(['string', 'null']), metadata: S(['object', 'null']),
  },
};
const Action = { type: 'object', description: 'add | update | complete | delete. update/complete/delete carry task_id (your id); add carries the task fields and links.contact_id.', additionalProperties: true };
const ref = (n) => ({ $ref: '#/components/schemas/' + n });
const ok = (schema, description = 'OK') => ({ description, content: { 'application/json': { schema } } });
const body = (schema) => ({ required: true, content: { 'application/json': { schema } } });
const idParam = { name: 'id', in: 'path', required: true, schema: S('string') };
const tzParam = { name: 'timezone', in: 'query', schema: S('string'), description: 'IANA zone for due times (or send X-Timezone). Default: the key\'s zone, else UTC.' };

export const openapi = (origin) => ({
  openapi: '3.1.0',
  info: { title: 'Dictask API', version: '1.0.0', description: 'Voice / text → tasks. Parse language into actions, store tasks, get webhooks, or let an AI agent use it over MCP.' },
  servers: [{ url: origin }],
  security: [{ bearer: [] }],
  components: {
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer', description: 'dk_live_… acts on the real account; dk_test_… on an isolated copy.' } },
    schemas: {
      Task, Action,
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: S('string'), message: S('string') } } } },
      ParseResult: { type: 'object', properties: { transcript: S('string', { description: 'Only when audio was sent.' }), actions: { type: 'array', items: ref('Action') }, needs_review: S('boolean') } },
      TaskInput: { type: 'object', additionalProperties: false, properties: { title: S('string'), notes: S('string'), due: S(['string', 'null']), priority: Task.properties.priority, list: S(['string', 'null']), recurrence: Task.properties.recurrence, remind_minutes_before: S(['integer', 'null']), done: S('boolean'), external_id: S(['string', 'null']), metadata: S(['object', 'null']) } },
    },
  },
  paths: {
    '/v1/parse': { post: {
      summary: 'Text or audio → actions (stateless unless ?apply=true)',
      description: 'JSON: { text, timezone, context: { contacts, open_tasks, lists } }. Or multipart/form-data: audio (file), timezone, language (en | auto = translate to English), context (JSON). With ?apply=true (needs the tasks scope) the actions are carried out on the account\'s tasks, and open tasks are loaded automatically.',
      parameters: [{ name: 'apply', in: 'query', schema: S('boolean') }],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['text'], properties: { text: S('string', { maxLength: 2000 }), timezone: S('string'), context: S('object') } } }, 'multipart/form-data': { schema: { type: 'object', required: ['audio'], properties: { audio: S('string', { format: 'binary' }), timezone: S('string'), language: S('string'), context: S('string') } } } } },
      responses: { 200: ok(ref('ParseResult')), 400: ok(ref('Error'), 'Bad input'), 401: ok(ref('Error'), 'Bad key'), 429: ok(ref('Error'), 'Groq rate limit'), 502: ok(ref('Error'), 'Groq failure') } } },
    '/v1/tasks': {
      get: { summary: 'List tasks', parameters: [tzParam, { name: 'done', in: 'query', schema: S('boolean') }, { name: 'list', in: 'query', schema: S('string') }, { name: 'external_id', in: 'query', schema: S('string') }, { name: 'due_before', in: 'query', schema: S('string') }, { name: 'due_after', in: 'query', schema: S('string') }, { name: 'updated_since', in: 'query', schema: S('string') }, { name: 'limit', in: 'query', schema: S('integer') }, { name: 'cursor', in: 'query', schema: S('string') }], responses: { 200: ok({ type: 'object', properties: { tasks: { type: 'array', items: ref('Task') }, next_cursor: S(['string', 'null']) } }) } },
      post: { summary: 'Create a task', description: 'Send Idempotency-Key to make retries safe. A duplicate external_id returns 409.', parameters: [tzParam, { name: 'Idempotency-Key', in: 'header', schema: S('string') }], requestBody: body(ref('TaskInput')), responses: { 201: ok(ref('Task'), 'Created'), 200: ok(ref('Task'), 'Replay of an earlier Idempotency-Key'), 409: ok(ref('Error'), 'external_id exists') } } },
    '/v1/tasks/{id}': {
      get: { summary: 'Get a task', parameters: [idParam, tzParam], responses: { 200: ok(ref('Task')), 404: ok(ref('Error')) } },
      patch: { summary: 'Update a task (done:true completes it; a repeating task also creates its next occurrence)', parameters: [idParam, tzParam], requestBody: body(ref('TaskInput')), responses: { 200: ok(ref('Task')) } },
      delete: { summary: 'Delete a task', parameters: [idParam], responses: { 200: ok(S('object')) } } },
    '/v1/tasks/{id}/complete': { post: { summary: 'Mark a task done', parameters: [idParam, tzParam], responses: { 200: ok(ref('Task')) } } },
    '/v1/webhooks': {
      get: { summary: 'List webhooks', responses: { 200: ok(S('object')) } },
      post: { summary: 'Register a webhook', description: 'Events: task.created, task.updated, task.completed, task.deleted. Each delivery is a POST with Dictask-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" using your secret>. Retried up to 3 times. Only changes made through this API fire webhooks.', requestBody: body({ type: 'object', required: ['url'], properties: { url: S('string'), events: { type: 'array', items: S('string') } } }), responses: { 201: ok(S('object'), 'Includes the secret, shown once') } } },
    '/v1/webhooks/{id}': { delete: { summary: 'Delete a webhook', parameters: [idParam], responses: { 200: ok(S('object')) } } },
    '/mcp': { post: { summary: 'MCP server (Streamable HTTP, JSON-RPC)', description: 'Tools: add_tasks_from_text, list_tasks, update_task, complete_task, delete_task.', requestBody: body(S('object')), responses: { 200: ok(S('object')) } } },
  },
});

export const docsPage = (origin) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Dictask API</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:2.5rem auto;padding:0 1rem;color:#111}pre{background:#f4f4f5;padding:.8rem 1rem;border-radius:8px;overflow:auto;font-size:13.5px}code{background:#f4f4f5;padding:.1em .3em;border-radius:4px}pre code{padding:0;background:none}h2{margin-top:2rem}a{color:#2563eb}</style></head><body>
<h1>Dictask API</h1>
<p>Turn speech or text into tasks, keep them in sync with the Dictask apps, get webhooks, and let AI agents use it over MCP. <a href="${origin}/openapi.json">OpenAPI spec</a></p>
<h2>Auth</h2>
<p>Send <code>Authorization: Bearer dk_live_…</code>. A <code>dk_test_…</code> key works the same but on an isolated copy of the account, so you can build safely.</p>
<h2>1. Parse (stateless)</h2>
<pre><code>curl ${origin}/v1/parse -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{
  "text": "Call Ravi from Acme tomorrow at 5, send the proposal Friday, urgent",
  "timezone": "Asia/Kolkata",
  "context": { "contacts": [{ "id": "c_812", "name": "Ravi Kumar", "company": "Acme" }],
               "open_tasks": [{ "id": "t_55", "title": "Send Acme proposal", "due": "2026-12-04" }] } }'</code></pre>
<p>Returns <code>{ actions: [...], needs_review }</code>. Your CRM applies the actions. Add <code>?apply=true</code> to let Dictask apply them to the account's own tasks.</p>
<h2>2. Tasks</h2>
<pre><code>POST   /v1/tasks              create (Idempotency-Key header makes retries safe; external_id must be unique)
GET    /v1/tasks              list: done, list, external_id, due_before, due_after, updated_since, limit, cursor
GET    /v1/tasks/{id}   PATCH /v1/tasks/{id}   DELETE /v1/tasks/{id}   POST /v1/tasks/{id}/complete</code></pre>
<p>Fields: <code>title, notes, due, priority, list, recurrence, remind_minutes_before, done, external_id, metadata</code>. Tasks appear on the phone and desktop apps as they are created.</p>
<h2>3. Webhooks</h2>
<p><code>POST /v1/webhooks {"url":"https://…"}</code> returns a secret once. Events: <code>task.created, task.updated, task.completed, task.deleted</code>. Verify <code>Dictask-Signature: t=…,v1=…</code> where <code>v1 = HMAC_SHA256(secret, t + "." + rawBody)</code>. Three attempts per event. Only changes made through the API fire webhooks.</p>
<h2>4. MCP for AI agents</h2>
<pre><code>{ "mcpServers": { "dictask": { "type": "http", "url": "${origin}/mcp", "headers": { "Authorization": "Bearer dk_live_…" } } } }</code></pre>
<p>Tools: <code>add_tasks_from_text, list_tasks, update_task, complete_task, delete_task</code>.</p>
<h2>5. Voice in your page</h2>
<pre><code>&lt;script src="${origin}/dictask-mic.js"&gt;&lt;/script&gt;
&lt;dictask-mic api-key="dk_test_…" language="auto"&gt;&lt;/dictask-mic&gt;
&lt;script&gt;document.querySelector('dictask-mic').addEventListener('dictask-result', e =&gt; console.log(e.detail.actions))&lt;/script&gt;</code></pre>
<p>Telugu, Hindi and mixed speech are translated to English first (<code>language="auto"</code>). A key in page source is public: use a test key, or set <code>endpoint</code> to your own server.</p>
<h2>Errors</h2>
<p><code>{ "error": { "code", "message" } }</code>: 400 bad input, 401 bad key, 403 missing scope, 404, 409 conflict, 429 rate limit (retry later), 502 upstream failure.</p>
</body></html>`;
