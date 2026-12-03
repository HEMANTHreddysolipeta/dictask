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

export const docsPage = (origin) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dictask API: documentation</title><meta name="description" content="Turn speech and text into tasks, sync tasks with your CRM, get webhooks, and give AI agents a to-do list.">
<style>
:root{--bg:#fff;--fg:#14161a;--mut:#5d6470;--line:#e4e6ea;--code:#f5f6f8;--acc:#2563eb;--ok:#15803d}
@media(prefers-color-scheme:dark){:root{--bg:#101215;--fg:#e8eaee;--mut:#9aa2af;--line:#272b33;--code:#181b20;--acc:#6ea0ff;--ok:#4ade80}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,Segoe UI,sans-serif}
.wrap{display:flex;max-width:1120px;margin:0 auto}nav{position:sticky;top:0;align-self:flex-start;width:230px;height:100vh;overflow:auto;padding:28px 16px;border-right:1px solid var(--line);font-size:14px;flex:none}
nav b{display:block;margin:16px 0 4px;color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.06em}nav a{display:block;padding:3px 0;color:var(--fg);text-decoration:none}nav a:hover{color:var(--acc)}
main{padding:28px 32px 80px;min-width:0;flex:1;max-width:820px}h1{font-size:34px;margin:0 0 6px}h2{margin:54px 0 8px;font-size:25px;padding-top:12px;border-top:1px solid var(--line)}h3{margin:30px 0 6px;font-size:18px}
p,li{color:var(--fg)}.lead{font-size:18px;color:var(--mut);margin-top:0}a{color:var(--acc)}code{background:var(--code);padding:.12em .35em;border-radius:5px;font-size:.9em}
pre{background:var(--code);padding:14px 16px;border-radius:10px;overflow:auto;font-size:13.5px;line-height:1.5;border:1px solid var(--line)}pre code{background:none;padding:0;font-size:inherit}
table{border-collapse:collapse;width:100%;font-size:14.5px;margin:10px 0}th,td{border:1px solid var(--line);padding:7px 10px;text-align:left;vertical-align:top}th{background:var(--code)}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:12px;margin:18px 0}.card{border:1px solid var(--line);border-radius:12px;padding:14px 16px}.card b{display:block;margin-bottom:4px}.card span{color:var(--mut);font-size:14.5px}
.note{border-left:4px solid var(--acc);background:var(--code);padding:10px 14px;border-radius:0 8px 8px 0;margin:14px 0}.warn{border-left-color:#d97706}
.m{display:inline-block;font:700 12px/1 ui-monospace,Consolas,monospace;padding:4px 7px;border-radius:5px;margin-right:8px;color:#fff;background:#64748b}.m.get{background:#0e7490}.m.post{background:var(--ok)}.m.patch{background:#b45309}.m.delete{background:#b91c1c}
.ep{font:600 15px ui-monospace,Consolas,monospace;margin:26px 0 6px}
@media(max-width:820px){nav{display:none}main{padding:20px 16px 60px}}
</style></head><body><div class="wrap">
<nav><b>Start</b><a href="#what">What you can do</a><a href="#quickstart">Quick start (2 min)</a><a href="#concepts">Keys, time zones, errors</a>
<b>Reference</b><a href="#parse">Parse speech or text</a><a href="#tasks">Tasks</a><a href="#webhooks">Webhooks</a><a href="#mcp">AI agents (MCP)</a><a href="#mic">Voice button for websites</a>
<b>Guides</b><a href="#crm">Sync with a CRM</a><a href="#limits">Limits</a><a href="#privacy">Privacy</a><a href="#faq">FAQ</a><b>Machine readable</b><a href="${origin}/openapi.json">OpenAPI spec</a></nav>
<main>
<h1>Dictask API</h1>
<p class="lead">Dictask turns what people say or type into real tasks: with dates, times, lists, priorities, reminders and repeats. This API gives the same engine to your CRM, your scripts, your website and your AI agents.</p>

<h2 id="what">What you can do with it</h2>
<div class="cards">
<div class="card"><b>Speech or text → tasks</b><span>"Call Ravi tomorrow at 5, send the proposal Friday, urgent" becomes two tasks, correctly dated. Works with edits too: "move the dentist to Monday", "I paid the rent".</span></div>
<div class="card"><b>Tasks in the Dictask apps</b><span>Create, read, update, complete and delete the same tasks people see on their phone and Windows widget, instantly.</span></div>
<div class="card"><b>CRM and tool sync</b><span>Attach your own id (<code>external_id</code>) and data (<code>metadata</code>) to each task, safe retries included.</span></div>
<div class="card"><b>Webhooks</b><span>Get a signed HTTP call when a task is created, changed, completed or deleted through the API.</span></div>
<div class="card"><b>AI agents (MCP)</b><span>Claude Code, Cursor, Claude Desktop and others can add and manage tasks in plain language.</span></div>
<div class="card"><b>Voice button</b><span>Drop a <code>&lt;dictask-mic&gt;</code> button into any web page. Telugu, Hindi and mixed speech are translated to English first.</span></div>
</div>
<p><b>Example ideas:</b> dictate a follow-up after a sales call and have it land in your CRM; create a task for every new lead; show a "tasks due" badge in your own dashboard; let your AI assistant manage your to-do list; voice-enabled task capture in your own app.</p>

<h2 id="quickstart">Quick start (2 minutes)</h2>
<ol>
<li><b>Make a key.</b> In the Dictask app (Android or Windows) open <b>Settings → Developer API</b>, type a name, choose <b>Test</b> and press <b>Create key</b>. Copy it now: it is shown once. Keys look like <code>dk_test_…</code>. You must be signed in, and have your Groq key saved in Dictask (that is what powers parsing).</li>
<li><b>Try it.</b> Send a sentence:
<pre><code>curl ${origin}/v1/parse \\
  -H "Authorization: Bearer YOUR_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"text":"Call Ravi tomorrow at 5 pm, and buy milk","timezone":"Asia/Kolkata"}'</code></pre>
You get back what Dictask understood: <code>{"actions":[{"action":"add","title":"Call Ravi","due":"2026-12-04T17:00:00+05:30",…}],"needs_review":false}</code>. Nothing is saved yet.</li>
<li><b>Save tasks.</b> Add <code>?apply=true</code> to the same call and Dictask also creates them in the account, or create one directly:
<pre><code>curl ${origin}/v1/tasks \\
  -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \\
  -d '{"title":"Send proposal to Acme","due":"2026-12-05T10:00:00+05:30","priority":"high"}'</code></pre></li>
<li><b>Go live.</b> Make a <b>Live</b> key (<code>dk_live_…</code>) to work on the real tasks. Test keys use a separate sandbox that you can fill and clear without touching real data.</li>
</ol>

<h2 id="concepts">Keys, time zones, errors</h2>
<h3>Authentication</h3>
<p>Send <code>Authorization: Bearer dk_live_…</code> on every request. Only a hash of each key is stored; lost keys cannot be recovered: revoke and make a new one in Settings → Developer API. A revoked key stops working within a minute. Everything is HTTPS-only; the API sends permissive CORS headers so browser code can call it, but never put a live key in a public web page.</p>
<table><tr><th>Key</th><th>Acts on</th></tr><tr><td><code>dk_live_…</code></td><td>The real account: the same tasks as the apps.</td></tr><tr><td><code>dk_test_…</code></td><td>An isolated sandbox copy. Same API, nothing the user sees is touched. Use it for development and demos.</td></tr></table>
<h3>Time zones and dates</h3>
<p>Due dates are either a date (<code>2026-12-05</code>, an all-day task) or an ISO 8601 date-time (<code>2026-12-05T17:00:00+05:30</code>). Dictask understands words like "tomorrow" and "5 pm" in the time zone you give: send <code>"timezone": "Asia/Kolkata"</code> (parse), or <code>?timezone=</code> / an <code>X-Timezone</code> header (tasks). Without one the key's zone is used, else UTC. Times in responses carry the offset for that zone. A date-time without an offset is read as local time in that zone.</p>
<h3>Errors</h3>
<p>Every error is JSON: <code>{"error":{"code":"invalid_request","message":"…"}}</code>.</p>
<table><tr><th>Status</th><th>code</th><th>Meaning / what to do</th></tr>
<tr><td>400</td><td>invalid_request, invalid_audio</td><td>Fix the request; <code>message</code> says what is wrong (unknown fields are rejected).</td></tr>
<tr><td>401</td><td>unauthorized</td><td>Missing, wrong or revoked key.</td></tr>
<tr><td>403</td><td>forbidden</td><td>The key lacks the scope for this call.</td></tr>
<tr><td>404</td><td>not_found</td><td>No such task / webhook / endpoint.</td></tr>
<tr><td>409</td><td>external_id_exists, no_groq_key, limit_reached</td><td>Duplicate <code>external_id</code>; or open Dictask Settings → Developer API and press "Save my Groq key for the API"; or too many webhooks.</td></tr>
<tr><td>413</td><td>body_too_large, audio_too_large</td><td>Body over 256 KB, audio over 10 MB.</td></tr>
<tr><td>429</td><td>rate_limited</td><td>The AI provider's free limit was hit. Wait and retry (the message says how long).</td></tr>
<tr><td>502</td><td>upstream_error, upstream_auth, storage_error</td><td>The AI provider or database failed, or the owner's Groq key was rejected. Retry shortly.</td></tr></table>

<h2 id="parse">Parse speech or text</h2>
<p class="ep"><span class="m post">POST</span>/v1/parse</p>
<p>Understands natural language and returns <b>actions</b>: <code>add</code>, <code>update</code>, <code>complete</code> or <code>delete</code>. By default it is <b>stateless</b>: it saves nothing, so your CRM stays in charge. Add <code>?apply=true</code> and Dictask carries the actions out on the account's own tasks.</p>
<h3>Request (JSON)</h3>
<table><tr><th>Field</th><th></th></tr>
<tr><td><code>text</code></td><td>Required. Up to 2,000 characters. Misheard speech is fine ("mail" for "meal" is handled).</td></tr>
<tr><td><code>timezone</code></td><td>IANA name, e.g. <code>Asia/Kolkata</code>. Decides what "tomorrow" and "5 pm" mean.</td></tr>
<tr><td><code>context.contacts</code></td><td>Optional. <code>[{"id":"c_812","name":"Ravi Kumar","company":"Acme"}]</code>. Tasks about a person come back with <code>links.contact_id</code>.</td></tr>
<tr><td><code>context.open_tasks</code></td><td>Optional. <code>[{"id":"t_55","title":"Send Acme proposal","due":"2026-12-04"}]</code>. Needed so "move the proposal to Friday" can point at your task. (With <code>?apply=true</code> the account's open tasks are loaded for you.)</td></tr>
<tr><td><code>context.lists</code></td><td>Optional. Names of your lists ("PGP"), so "#pgp" and "the PGP list" land in the right one.</td></tr></table>
<p>Up to 200 items per context array. Dictask only sends the model the contacts and tasks the sentence is about, so large lists are fine.</p>
<h3>Response</h3>
<pre><code>{
  "actions": [
    { "action": "add", "title": "Call Ravi", "notes": "", "due": "2026-12-04T17:00:00+05:30",
      "priority": "none", "list": null, "recurrence": "none", "remind_minutes_before": null,
      "links": { "contact_id": "c_812" } },
    { "action": "update", "task_id": "t_55", "due": "2026-12-05", "priority": "high" }
  ],
  "needs_review": true
}</code></pre>
<ul><li><b>add</b>: a new task. <code>links.contact_id</code> appears when a contact matched.</li>
<li><b>update</b>: <code>task_id</code> is <i>your</i> id from <code>open_tasks</code>; only the fields that change are present.</li>
<li><b>complete</b> / <b>delete</b>: just <code>task_id</code>.</li>
<li><code>needs_review</code> is <code>true</code> if any update or delete came back, or a contact match was ambiguous. Show it to a human before applying.</li></ul>
<h3>Audio instead of text</h3>
<p>Send <code>multipart/form-data</code> with the recording in <code>audio</code> (wav, mp3, m4a, webm, ogg; up to 10 MB), plus optional <code>timezone</code>, <code>language</code> and <code>context</code> (a JSON string). <code>language=en</code> transcribes English; <code>language=auto</code> understands Telugu, Hindi and mixed speech and translates it to English. The response adds <code>transcript</code>. <b>Tip:</b> send <code>context.contacts</code> with audio: the names are given to the speech model as spelling hints, so "Ravi" is not heard as "Ruvvi".</p>
<pre><code>curl ${origin}/v1/parse -H "Authorization: Bearer YOUR_KEY" \\
  -F audio=@note.wav -F timezone=Asia/Kolkata -F language=auto</code></pre>
<h3>Apply to the account: <code>?apply=true</code></h3>
<p>Needs a key with the tasks scope (all keys made in the app have it). The response adds <code>applied</code>, one entry per action: <code>{"action":"add","task":{…}}</code>, <code>{"action":"complete","task":{…}}</code>, <code>{"action":"delete","id":"…","deleted":true}</code>, or <code>{"action":"update","task_id":"…","error":{…}}</code> if one could not be applied.</p>
<p>Example sentences that work: "Remind me to pay rent on the 1st of every month", "Call mom next Monday", "Gym every weekday at 6 am", "Buy milk and eggs tonight", "Move the dentist to Friday at 11", "Mark the Acme proposal done", "Delete the milk task".</p>

<h2 id="tasks">Tasks</h2>
<p>These are the same tasks the Dictask apps show, in real time. Anything you create appears on the phone and the Windows widget.</p>
<h3>The task object</h3>
<table><tr><th>Field</th><th>Type</th><th></th></tr>
<tr><td><code>id</code></td><td>string</td><td>Assigned by Dictask.</td></tr>
<tr><td><code>title</code></td><td>string</td><td>Required on create. Up to 200 characters.</td></tr>
<tr><td><code>notes</code></td><td>string</td><td>Up to 2,000 characters.</td></tr>
<tr><td><code>due</code></td><td>string | null</td><td><code>2026-12-05</code> (all day) or <code>2026-12-05T17:00:00+05:30</code>.</td></tr>
<tr><td><code>priority</code></td><td>enum</td><td><code>none</code> · <code>low</code> · <code>medium</code> · <code>high</code></td></tr>
<tr><td><code>list</code></td><td>string | null</td><td>List name, up to 60 characters (e.g. <code>Sales</code>).</td></tr>
<tr><td><code>recurrence</code></td><td>enum</td><td><code>none</code> · <code>daily</code> · <code>weekdays</code> · <code>weekly</code> · <code>monthly</code> · <code>yearly</code></td></tr>
<tr><td><code>remind_minutes_before</code></td><td>integer | null</td><td>0 to 10080. Only applies when <code>due</code> has a time. 0 = at the due time.</td></tr>
<tr><td><code>done</code>, <code>completed_at</code></td><td>bool, string</td><td>Completion state.</td></tr>
<tr><td><code>created_at</code>, <code>updated_at</code></td><td>string</td><td>ISO 8601 (UTC).</td></tr>
<tr><td><code>external_id</code></td><td>string | null</td><td>Your own id for this task (unique per account, up to 200 characters).</td></tr>
<tr><td><code>metadata</code></td><td>object | null</td><td>Anything you want to keep with it, up to 4 KB (a deal id, a contact id…). The apps never see or change it.</td></tr></table>

<p class="ep"><span class="m post">POST</span>/v1/tasks</p>
<p>Creates a task and returns it (<code>201</code>). Send an <code>Idempotency-Key</code> header (any unique string) so a retried request cannot create a duplicate: the repeat returns the original task with <code>200</code> and <code>Idempotent-Replay: true</code>. A repeated <code>external_id</code> returns <code>409 external_id_exists</code>.</p>
<pre><code>curl ${origin}/v1/tasks -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \\
  -H "Idempotency-Key: lead-4821-followup" -d '{
  "title": "Follow up with Acme", "due": "2026-12-08T11:00:00+05:30", "priority": "high",
  "list": "Sales", "recurrence": "none", "remind_minutes_before": 15,
  "external_id": "crm-lead-4821", "metadata": { "deal": 4821, "stage": "proposal" } }'</code></pre>
<p class="ep"><span class="m get">GET</span>/v1/tasks</p>
<p>Lists tasks, sorted like the app (open first, by date). Returns <code>{"tasks":[…],"next_cursor":"50"}</code>; pass <code>next_cursor</code> as <code>cursor</code> for the next page.</p>
<table><tr><th>Query</th><th></th></tr><tr><td><code>done</code></td><td><code>true</code> or <code>false</code></td></tr><tr><td><code>list</code></td><td>List name (case-insensitive)</td></tr><tr><td><code>external_id</code></td><td>Find your own record</td></tr>
<tr><td><code>due_after</code>, <code>due_before</code></td><td>Date or date-time. After is inclusive, before is exclusive. Tasks with no due date never match.</td></tr>
<tr><td><code>updated_since</code></td><td>ISO date-time. Poll for changes since your last sync.</td></tr><tr><td><code>limit</code>, <code>cursor</code></td><td>Page size 1 to 200 (default 50) and offset.</td></tr><tr><td><code>timezone</code></td><td>Zone for the <code>due</code> values returned.</td></tr></table>
<p class="ep"><span class="m get">GET</span>/v1/tasks/{id}</p>
<p class="ep"><span class="m patch">PATCH</span>/v1/tasks/{id}</p>
<p>Send only what changes. <code>"due": null</code> clears the date; <code>"external_id": null</code> clears the link. <code>"done": true</code> completes the task and, if it repeats, also creates the next occurrence exactly like ticking it in the app: the response then includes <code>next_task</code>. <code>"done": false</code> reopens it.</p>
<p class="ep"><span class="m post">POST</span>/v1/tasks/{id}/complete</p>
<p>Shortcut for <code>PATCH {"done":true}</code>.</p>
<p class="ep"><span class="m delete">DELETE</span>/v1/tasks/{id}</p>
<p>Deletes the task. Returns <code>{"id":"…","deleted":true}</code>.</p>

<h2 id="webhooks">Webhooks</h2>
<p>Get an HTTP call when tasks change. Register an <b>https</b> URL (up to 10 per account):</p>
<pre><code>curl ${origin}/v1/webhooks -H "Authorization: Bearer YOUR_KEY" -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/dictask-hook","events":["task.created","task.completed"]}'</code></pre>
<p>The response contains a <code>secret</code> (<code>whsec_…</code>). <b>It is shown once</b>: save it. <code>GET /v1/webhooks</code> lists webhooks (without secrets) and <code>DELETE /v1/webhooks/{id}</code> removes one. <code>events</code> defaults to all four: <code>task.created</code>, <code>task.updated</code>, <code>task.completed</code>, <code>task.deleted</code>.</p>
<div class="note warn"><b>Good to know:</b> webhooks fire for changes made <b>through this API</b> (REST, <code>?apply=true</code>, MCP). Edits a person makes inside the Dictask apps do not trigger them. To catch those, poll <code>GET /v1/tasks?updated_since=…</code>.</div>
<h3>What you receive</h3>
<pre><code>POST https://example.com/dictask-hook
Dictask-Event: task.completed
Dictask-Signature: t=1764740000,v1=9c1f…e07a
Content-Type: application/json

{ "id": "evt_8a2f…", "type": "task.completed", "created_at": "2026-12-03T10:00:00.000Z",
  "data": { "task": { "id": "…", "title": "Follow up with Acme", "done": true, … } } }</code></pre>
<p>The URL must be reachable from the public internet. Reply with any <code>2xx</code> within 5 seconds. Otherwise Dictask retries (3 attempts in total: immediately, after 1 s and after 5 s). Use <code>id</code> to ignore duplicates.</p>
<h3>Verify the signature</h3>
<p><code>v1</code> is the hex HMAC-SHA256, using your secret, of the text <code>t + "." + raw request body</code>. Check it, and reject old timestamps.</p>
<pre><code>// Node.js
const crypto = require('crypto');
function verify(rawBody, header, secret) {
  const t = header.split(',')[0].slice(2), v1 = header.split(',')[1].slice(3);
  const expected = crypto.createHmac('sha256', secret).update(t + '.' + rawBody).digest('hex');
  const fresh = Math.abs(Date.now() / 1000 - Number(t)) < 300;
  return fresh && expected.length === v1.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}</code></pre>
<pre><code># Python
import hmac, hashlib, time
def verify(raw_body: bytes, header: str, secret: str) -> bool:
    t, v1 = header.split(',')[0][2:], header.split(',')[1][3:]
    expected = hmac.new(secret.encode(), t.encode() + b'.' + raw_body, hashlib.sha256).hexdigest()
    return abs(time.time() - int(t)) < 300 and hmac.compare_digest(expected, v1)</code></pre>

<h2 id="mcp">AI agents (MCP)</h2>
<p>Dictask is an MCP server, so AI assistants can manage the user's tasks in plain language: "add a task to call Ravi tomorrow at 5", "what is due this week?", "mark the proposal done". The endpoint is <code>${origin}/mcp</code> (Streamable HTTP) and it uses your API key.</p>
<h3>Connect</h3>
<pre><code># Claude Code
claude mcp add --transport http dictask ${origin}/mcp --header "Authorization: Bearer YOUR_KEY"

# Cursor: ~/.cursor/mcp.json
{ "mcpServers": { "dictask": { "url": "${origin}/mcp", "headers": { "Authorization": "Bearer YOUR_KEY" } } } }

# Claude Desktop: claude_desktop_config.json
{ "mcpServers": { "dictask": { "command": "npx",
  "args": ["-y", "mcp-remote", "${origin}/mcp", "--header", "Authorization: Bearer YOUR_KEY"] } } }</code></pre>
<p>The Settings → Developer API screen in the app has a "Copy Claude Code command" button that fills your new key in for you.</p>
<h3>Tools</h3>
<table><tr><th>Tool</th><th></th></tr>
<tr><td><code>add_tasks_from_text</code></td><td>Natural language in; tasks added, edited, completed or deleted. Returns what changed. Args: <code>text</code>, optional <code>timezone</code>.</td></tr>
<tr><td><code>list_tasks</code></td><td>Args: <code>done</code>, <code>list</code>, <code>due_before</code>, <code>due_after</code>, <code>limit</code>.</td></tr>
<tr><td><code>update_task</code></td><td>Args: <code>task_id</code> plus any task fields.</td></tr>
<tr><td><code>complete_task</code></td><td>Arg: <code>task_id</code>.</td></tr>
<tr><td><code>delete_task</code></td><td>Arg: <code>task_id</code>.</td></tr></table>

<h2 id="mic">Voice button for websites</h2>
<p>One script tag gives your page a hold-to-talk button that records, translates if needed, and returns the parsed actions:</p>
<pre><code>&lt;script src="${origin}/dictask-mic.js"&gt;&lt;/script&gt;
&lt;dictask-mic api-key="dk_test_…" language="auto" timezone="Asia/Kolkata"&gt;&lt;/dictask-mic&gt;
&lt;script&gt;
  document.querySelector('dictask-mic').addEventListener('dictask-result', function (e) {
    console.log(e.detail.transcript, e.detail.actions);   // apply them in your own app
  });
&lt;/script&gt;</code></pre>
<p>Attributes: <code>api-key</code>, <code>endpoint</code> (default this API's <code>/v1/parse</code>), <code>timezone</code>, <code>language</code> (<code>en</code> or <code>auto</code>), <code>context-url</code> (a URL returning your <code>context</code> JSON). Events: <code>dictask-result</code> and <code>dictask-error</code>.</p>
<div class="note warn"><b>Never put a live key in page source</b>: anyone can read it. Use a <code>dk_test_</code> key for demos, or set <code>endpoint</code> to your own server that adds the real key and forwards the request.</div>

<h2 id="crm">Guide: sync with a CRM</h2>
<ol>
<li><b>Create:</b> when a lead gets a follow-up, <code>POST /v1/tasks</code> with <code>external_id</code> = your record id, <code>metadata</code> = anything you need, and an <code>Idempotency-Key</code> so retries are safe.</li>
<li><b>Update:</b> look the task up with <code>GET /v1/tasks?external_id=…</code>, then <code>PATCH</code> it.</li>
<li><b>React:</b> register a webhook for <code>task.completed</code> to mark the CRM activity done when it is completed through the API, and poll <code>GET /v1/tasks?updated_since=…</code> every few minutes to catch edits made in the apps.</li>
<li><b>Dictate:</b> send a rep's spoken note to <code>/v1/parse</code> with <code>context.contacts</code> filled from your CRM. Show the returned actions for approval (<code>needs_review</code>), then create them with your own code.</li></ol>
<pre><code>// Node.js 18+
const API = '${origin}', KEY = process.env.DICTASK_KEY;
async function dictask(path, method, body) {
  const r = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); if (!r.ok) throw new Error(j.error.code + ': ' + j.error.message); return j;
}
const parsed = await dictask('/v1/parse', 'POST', { text: 'Call Ravi tomorrow at 5', timezone: 'Asia/Kolkata',
  context: { contacts: [{ id: 'c_812', name: 'Ravi Kumar', company: 'Acme' }] } });
for (const a of parsed.actions) if (a.action === 'add' && a.links.contact_id)
  await dictask('/v1/tasks', 'POST', { title: a.title, due: a.due, priority: a.priority, external_id: 'crm-' + a.links.contact_id + '-' + a.due,
    metadata: { contact_id: a.links.contact_id } });</code></pre>
<pre><code># Python
import os, requests
API, H = '${origin}', {'Authorization': 'Bearer ' + os.environ['DICTASK_KEY']}
r = requests.post(API + '/v1/parse', headers=H, json={'text': 'Pay rent every month on the 1st', 'timezone': 'Asia/Kolkata'})
r.raise_for_status(); print(r.json()['actions'])
t = requests.post(API + '/v1/tasks', headers=H, json={'title': 'Call Ravi', 'due': '2026-12-04T17:00:00+05:30'}).json()
requests.post(API + '/v1/tasks/' + t['id'] + '/complete', headers=H)</code></pre>

<h2 id="limits">Limits</h2>
<table><tr><th></th><th></th></tr>
<tr><td>Text per parse</td><td>2,000 characters</td></tr><tr><td>Audio per parse</td><td>10 MB</td></tr><tr><td>JSON request body</td><td>256 KB</td></tr><tr><td>Context items per array</td><td>200</td></tr>
<tr><td>Title / notes / list / metadata</td><td>200 chars / 2,000 chars / 60 chars / 4 KB</td></tr><tr><td>API keys per account</td><td>10</td></tr><tr><td>Webhooks per account</td><td>10</td></tr>
<tr><td>Tasks page size</td><td>200 (cursor to continue). Listing covers up to the account's first 2,000 tasks.</td></tr>
<tr><td>Parse speed / volume</td><td>Parsing runs on the account owner's free Groq plan, so it is rate limited by Groq (a <code>429</code> tells you when to retry). Plain task calls have no such limit.</td></tr></table>

<h2 id="privacy">Privacy</h2>
<ul><li>Text and audio you parse are sent to Groq (the speech and AI provider) with the account owner's own Groq key; they are not stored by Dictask.</li>
<li>Tasks live in the same private account as the apps; only that account's owner, and keys they created, can reach them.</li>
<li>Dictask stores only a hash of each API key. Revoke a key any time in Settings → Developer API.</li></ul>

<h2 id="faq">FAQ</h2>
<p><b>Do I need a Groq key?</b> Only for parsing (speech/text → tasks). Creating and managing tasks works without it. Get a free key at console.groq.com/keys, add it in the Dictask app, then press "Save my Groq key for the API".</p>
<p><b>Do changes show up in the app?</b> Yes, within a moment, on every device signed in to that account.</p>
<p><b>Why did a parse return no actions?</b> Nothing task-like was found (small talk or silence). Check <code>transcript</code> for audio.</p>
<p><b>Can I get tasks edited in the app pushed to me?</b> Not as webhooks. Poll with <code>updated_since</code>.</p>
<p><b>A key stopped working?</b> It was revoked, or it was mistyped: check Settings → Developer API.</p>
<p><b>Machine-readable spec?</b> <a href="${origin}/openapi.json">/openapi.json</a> (OpenAPI 3.1).</p>
</main></div></body></html>`;
