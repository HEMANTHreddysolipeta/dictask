// Dictask API (Cloudflare Worker, free tier). Routes: /v1/parse, /v1/tasks, /v1/webhooks, /mcp, plus docs.
import { ApiError, json, bad, checkTimezone } from './util.js';
import { authenticate } from './auth.js';
import { validate, parseText, transcribe, hintsFrom, MAX_AUDIO } from './parse.js';
import { firestore } from './firestore.js';
import { repo, parseAndApply } from './tasks.js';
import { webhooks } from './webhooks.js';
import { handleMcp } from './mcp.js';
import { docsPage, openapi, micScript } from './docs.js';

const CORS = {
  'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Idempotency-Key, X-Timezone', 'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(req, env, ctx) {
    let res;
    try { res = await route(req, env, ctx); }
    catch (e) {
      if (e instanceof ApiError) res = json(e.status, { error: { code: e.code, message: e.message } });
      else { console.error(e); res = json(500, { error: { code: 'internal', message: 'Something went wrong.' } }); }
    }
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(CORS)) h.set(k, v);
    return new Response(res.body, { status: res.status, headers: h });
  },
};

const MAX_BODY = 256 * 1024;
const readJson = async (req) => {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new ApiError(413, 'body_too_large', 'Request body is over 256 KB.');
  try { return JSON.parse(text); } catch { return bad('Body must be valid JSON.'); }
};

async function route(req, env, ctx) {
  const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204 });

  if (req.method === 'GET') {
    if (path === '/') return new Response(docsPage(url.origin), { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    if (path === '/openapi.json') return json(200, openapi(url.origin));
    if (path === '/dictask-mic.js') return new Response(micScript(url.origin), { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
  }

  if (path === '/v1/parse') {
    if (req.method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Use POST.');
    const key = await authenticate(req, env, 'parse');
    const ct = req.headers.get('Content-Type') || '';
    let input, audio = null, language = 'en';
    if (ct.includes('multipart/form-data')) {
      const form = await req.formData();
      audio = form.get('audio');
      if (!audio || typeof audio === 'string') bad('Send the recording as the `audio` file field.');
      if (audio.size > MAX_AUDIO) throw new ApiError(413, 'audio_too_large', 'Audio is over 10 MB.');
      let context; try { context = form.get('context') ? JSON.parse(form.get('context')) : {}; } catch { bad('`context` must be JSON.'); }
      input = validate({ text: form.get('text') || '', timezone: form.get('timezone') || undefined, context }, { needText: false });
      language = (form.get('language') || 'en').toString();
    } else input = validate(await readJson(req));
    input.timezone ||= req.headers.get('X-Timezone') ? checkTimezone(req.headers.get('X-Timezone')) : key.tz || 'UTC';
    let transcript;
    if (audio) {
      transcript = await transcribe(audio, language === 'auto' ? 'auto' : language, key.groqKey, hintsFrom(input));
      input.text = (transcript || '').slice(0, 2000);
      if (!input.text) return json(200, { transcript: '', actions: [], needs_review: false });
    }
    let out;
    if (url.searchParams.get('apply') === 'true') {
      const k = await authenticate(req, env, 'tasks');
      out = await parseAndApply(withHooks(env, ctx, k, input.timezone), input, key.groqKey);
    } else out = await parseText(input, key.groqKey);
    return json(200, transcript === undefined ? out : { transcript, ...out });
  }

  if (path === '/mcp') {
    if (req.method !== 'POST') return json(405, { error: { code: 'method_not_allowed', message: 'Use POST with a JSON-RPC message.' } }, { Allow: 'POST' });
    const key = await authenticate(req, env, 'tasks');
    let msg; try { msg = await readJson(req); } catch (e) { if (e.status === 413) throw e; return json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    const defaultTz = req.headers.get('X-Timezone') ? checkTimezone(req.headers.get('X-Timezone')) : key.tz || 'UTC';
    const run = (m) => handleMcp(m, { make: (tz) => withHooks(env, ctx, key, tz), key, defaultTz });
    if (Array.isArray(msg)) {
      const rs = (await Promise.all(msg.map(run))).filter(Boolean);
      return rs.length ? json(200, rs) : new Response(null, { status: 202 });
    }
    const r = await run(msg);
    return r ? json(200, r) : new Response(null, { status: 202 });
  }

  if (path === '/v1/tasks' || path.startsWith('/v1/tasks/') || path === '/v1/webhooks' || path.startsWith('/v1/webhooks/')) {
    const key = await authenticate(req, env, 'tasks');
    const seg = path.split('/').slice(2); // ['tasks', id?, action?]
    const tz = url.searchParams.get('timezone') ? checkTimezone(url.searchParams.get('timezone')) : req.headers.get('X-Timezone') ? checkTimezone(req.headers.get('X-Timezone')) : key.tz || 'UTC';
    const method = req.method, id = seg[1] ? decodeURIComponent(seg[1]) : null;
    const wrongMethod = () => { throw new ApiError(405, 'method_not_allowed', 'Method not allowed here.'); };

    if (seg[0] === 'webhooks') {
      const w = webhooks(firestore(env), key.uid);
      if (!id) return method === 'POST' ? json(201, await w.create(await readJson(req))) : method === 'GET' ? json(200, await w.list()) : wrongMethod();
      return method === 'DELETE' && !seg[2] ? json(200, await w.remove(id)) : wrongMethod();
    }

    const r = withHooks(env, ctx, key, tz);
    if (!id) {
      if (method === 'POST') {
        const { task, replay } = await r.create(await readJson(req), req.headers.get('Idempotency-Key') || null);
        return json(replay ? 200 : 201, task, replay ? { 'Idempotent-Replay': 'true' } : {});
      }
      if (method === 'GET') {
        const p = url.searchParams, num = (n) => { const v = p.get(n); if (v == null) return undefined; const x = Number(v); return Number.isInteger(x) && x >= 0 ? x : bad(`\`${n}\` must be a non-negative integer.`); };
        const done = p.get('done');
        if (done != null && done !== 'true' && done !== 'false') bad('`done` must be true or false.');
        return json(200, await r.list({ done: done == null ? null : done === 'true', list: p.get('list'), external_id: p.get('external_id'), due_before: p.get('due_before'), due_after: p.get('due_after'), updated_since: p.get('updated_since'), limit: num('limit'), cursor: num('cursor') }));
      }
      return wrongMethod();
    }
    if (seg[2] === 'complete' && !seg[3]) return method === 'POST' ? json(200, (await r.complete(id)).task) : wrongMethod();
    if (seg[2]) throw new ApiError(404, 'not_found', 'Unknown endpoint.');
    if (method === 'GET') return json(200, await r.get(id));
    if (method === 'PATCH') { const { task, next_task } = await r.patch(id, await readJson(req)); return json(200, next_task ? { ...task, next_task } : task); }
    if (method === 'DELETE') return json(200, await r.remove(id));
    return wrongMethod();
  }

  throw new ApiError(404, 'not_found', 'Unknown endpoint.');
}

/** A task repo that also fires webhooks after the response is sent (ctx.waitUntil keeps the Worker alive for retries). */
function withHooks(env, ctx, key, tz) {
  const fsc = firestore(env), hooks = webhooks(fsc, key.uid);
  return repo(env, fsc, key, tz, (type, task) => ctx.waitUntil(hooks.deliver(type, task)));
}
