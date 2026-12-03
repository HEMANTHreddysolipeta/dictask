// API keys: the API_KEYS secret maps sha256(key) → { owner, groqKey, uid, scopes, tz }.
// dk_live_ keys act on the real account; dk_test_ keys act on an isolated copy ("test-<uid>") so integrations can be tried safely.
import { ApiError, sha256hex } from './util.js';

export async function authenticate(req, env, scope) {
  const m = /^Bearer\s+(dk_(?:live|test)_\S+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) throw new ApiError(401, 'unauthorized', 'Send Authorization: Bearer dk_live_… (or dk_test_…)');
  let keys;
  try { keys = JSON.parse(env.API_KEYS || '{}'); } catch { keys = {}; }
  const k = keys[await sha256hex(m[1])];
  if (!k) throw new ApiError(401, 'unauthorized', 'Invalid API key.');
  if (!(k.scopes || []).includes(scope)) throw new ApiError(403, 'forbidden', `This API key does not have the "${scope}" scope.`);
  if (scope === 'parse' && !k.groqKey) throw new ApiError(500, 'misconfigured', 'This key has no Groq key attached.');
  if (scope === 'tasks' && !k.uid) throw new ApiError(500, 'misconfigured', 'This key is not linked to a Dictask account.');
  const test = m[1].startsWith('dk_test_');
  return { ...k, test, uid: k.uid ? (test ? 'test-' + k.uid : k.uid) : null };
}
