// MCP server (Streamable HTTP, stateless JSON replies) so AI agents can use a Dictask account.
import { ApiError, checkTimezone } from './util.js';
import { parseAndApply } from './tasks.js';

const PROTOCOL = '2025-06-18';
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const fieldProps = {
  title: { type: 'string' }, notes: { type: 'string' }, due: { type: ['string', 'null'], description: 'YYYY-MM-DD or ISO 8601 date-time' },
  priority: { enum: ['none', 'low', 'medium', 'high'] }, list: { type: ['string', 'null'] },
  recurrence: { enum: ['none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly'] }, remind_minutes_before: { type: ['integer', 'null'] },
};
const TOOLS = [
  { name: 'add_tasks_from_text', description: 'Turn natural language ("call Ravi tomorrow at 5, send the proposal Friday, urgent") into tasks and apply it: adds, edits, completes or deletes tasks. Returns what changed.',
    inputSchema: obj({ text: { type: 'string', description: 'What the user said or wants, up to 2000 characters' }, timezone: { type: 'string', description: 'IANA timezone such as Asia/Kolkata' } }, ['text']) },
  { name: 'list_tasks', description: 'List tasks, sorted by due date.', inputSchema: obj({ done: { type: 'boolean' }, list: { type: 'string' }, due_before: { type: 'string' }, due_after: { type: 'string' }, limit: { type: 'integer' }, timezone: { type: 'string' } }) },
  { name: 'update_task', description: 'Change fields of one task.', inputSchema: obj({ task_id: { type: 'string' }, ...fieldProps, timezone: { type: 'string' } }, ['task_id']) },
  { name: 'complete_task', description: 'Mark a task done (a repeating task also gets its next occurrence).', inputSchema: obj({ task_id: { type: 'string' } }, ['task_id']) },
  { name: 'delete_task', description: 'Delete a task permanently.', inputSchema: obj({ task_id: { type: 'string' } }, ['task_id']) },
];

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const text = (v, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(v) }], isError });

/** @param make (timezone) → repo for the caller's account. Returns a JSON-RPC response object, or null for notifications. */
export async function handleMcp(msg, { make, key, defaultTz }) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(msg?.id ?? null, -32600, 'Invalid request.');
  const { id, method, params = {} } = msg;
  if (id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (method) {
    case 'initialize': return reply(id, { protocolVersion: params.protocolVersion || PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'dictask', version: '1.0.0' }, instructions: 'Dictask: voice/text to-dos. Use add_tasks_from_text for anything said in natural language.' });
    case 'ping': return reply(id, {});
    case 'tools/list': return reply(id, { tools: TOOLS });
    case 'tools/call': {
      const a = params.arguments || {};
      try {
        if (!TOOLS.some((t) => t.name === params.name)) return fail(id, -32602, `Unknown tool ${params.name}.`);
        const tz = a.timezone ? checkTimezone(a.timezone) : defaultTz;
        const r = make(tz);
        switch (params.name) {
          case 'add_tasks_from_text': {
            if (typeof a.text !== 'string' || !a.text.trim() || a.text.length > 2000) throw new ApiError(400, 'invalid_request', '`text` must be 1–2000 characters.');
            const groq = await key.groq();
            if (!groq || !key.scopes.includes('parse')) throw new ApiError(403, 'forbidden', 'This API key has no parse access.');
            const { actions, needs_review, applied } = await parseAndApply(r, { text: a.text.trim(), timezone: tz, contacts: [], lists: [] }, groq);
            return reply(id, text({ needs_review, applied, actions: actions.length }));
          }
          case 'list_tasks': { const { timezone, ...q } = a; return reply(id, text(await r.list(q))); }
          case 'update_task': { const { task_id, timezone, ...body } = a; return reply(id, text((await r.patch(task_id, body)).task)); }
          case 'complete_task': return reply(id, text(await r.complete(a.task_id)));
          default: return reply(id, text(await r.remove(a.task_id)));
        }
      } catch (e) {
        if (e instanceof ApiError) return reply(id, text({ error: { code: e.code, message: e.message } }, true));
        console.error(e);
        return reply(id, text({ error: { code: 'internal', message: 'Something went wrong.' } }, true));
      }
    }
    default: return fail(id, -32601, `Method not found: ${method}`);
  }
}
