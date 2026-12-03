// API keys come from two places: the API_KEYS secret (hand-made keys) and Firestore api_keys/{sha256(key)}
// (keys created inside the Dictask app, so an account owner can make and revoke their own).
// dk_live_ keys act on the real account; dk_test_ keys act on an isolated copy ("test-<uid>") so integrations can be tried safely.
import { ApiError, sha256hex } from './util.js';
import { firestore } from './firestore.js';

const cache = new Map(); // hash → { k, exp }: keeps Firestore reads low; a revoked key stops working within a minute
const TTL = 60000;

async function lookup(env, hash) {
  const hit = cache.get(hash);
  if (hit && hit.exp > Date.now()) return hit.k;
  let keys;
  try { keys = JSON.parse(env.API_KEYS || '{}'); } catch { keys = {}; }
  let k = keys[hash] ?? null;
  if (!k) {
    const d = await firestore(env).get(`api_keys/${hash}`);
    if (d) k = { owner: d.data.name || 'app key', uid: d.data.uid, tz: d.data.tz || undefined, scopes: d.data.scopes || ['parse', 'tasks'], fromApp: true };
  }
  if (cache.size > 500) cache.clear();
  cache.set(hash, { k, exp: Date.now() + TTL });
  return k;
}

/** The Groq key an app-created API key uses: the owner's own, saved by the app at users/{uid}/api_config/groq. */
async function groqFor(env, k) {
  if (k.groqKey) return k.groqKey;
  const d = await firestore(env).get(`users/${k.uid}/api_config/groq`);
  const g = d?.data?.groqKey;
  if (!g) throw new ApiError(409, 'no_groq_key', 'Open Dictask → Settings → Developer API and press "Save my Groq key for the API".');
  k.groqKey = g; // stays cached for this key's TTL
  return g;
}

export async function authenticate(req, env, scope) {
  const m = /^Bearer\s+(dk_(?:live|test)_[A-Za-z0-9_-]{20,64})$/.exec(req.headers.get('Authorization') || '');
  if (!m) throw new ApiError(401, 'unauthorized', 'Send Authorization: Bearer dk_live_… (or dk_test_…)');
  const k = await lookup(env, await sha256hex(m[1]));
  if (!k) throw new ApiError(401, 'unauthorized', 'Invalid API key.');
  if (!(k.scopes || []).includes(scope)) throw new ApiError(403, 'forbidden', `This API key does not have the "${scope}" scope.`);
  if (scope === 'tasks' && !k.uid) throw new ApiError(500, 'misconfigured', 'This key is not linked to a Dictask account.');
  const test = m[1].startsWith('dk_test_');
  const out = { ...k, test, uid: k.uid ? (test ? 'test-' + k.uid : k.uid) : null };
  // Parsing needs a Groq key: a hand-made key carries one, an app-made key uses its owner's saved one.
  out.groq = async () => out.groqKey ?? (k.fromApp ? groqFor(env, k) : null);
  if (scope === 'parse') {
    out.groqKey = await out.groq();
    if (!out.groqKey) throw new ApiError(500, 'misconfigured', 'This key has no Groq key attached.');
  }
  return out;
}
