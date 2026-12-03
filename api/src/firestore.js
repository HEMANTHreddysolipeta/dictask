// Firestore over REST (Workers can't run the Firebase SDK). Auth: a service account (GOOGLE_SERVICE_ACCOUNT secret)
// or, for local tests, the emulator (FIRESTORE_EMULATOR_HOST). Spark plan only: no Cloud Functions involved.
import { ApiError } from './util.js';

const enc = (v) => {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  return { mapValue: { fields: encFields(v) } };
};
const encFields = (o) => Object.fromEntries(Object.entries(o).map(([k, x]) => [k, enc(x)]));
const dec = (v) => 'nullValue' in v ? null : 'booleanValue' in v ? v.booleanValue : 'integerValue' in v ? Number(v.integerValue) : 'doubleValue' in v ? v.doubleValue
  : 'stringValue' in v ? v.stringValue : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'mapValue' in v ? decFields(v.mapValue.fields || {}) : null;
const decFields = (f) => Object.fromEntries(Object.entries(f).map(([k, x]) => [k, dec(x)]));
const doc = (d) => ({ id: d.name.slice(d.name.lastIndexOf('/') + 1), data: decFields(d.fields || {}) });

const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64uStr = (s) => b64u(new TextEncoder().encode(s));

/** Signs a service-account JWT (RS256) and trades it for a short-lived OAuth token. Exported for tests. */
export async function signJwt(sa, now = Math.floor(Date.now() / 1000)) {
  const head = b64uStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64uStr(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: sa.token_uri || 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const der = Uint8Array.from(atob(sa.private_key.replace(/-----[A-Z ]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  return `${head}.${claim}.${b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${head}.${claim}`)))}`;
}

let cached = null;
async function accessToken(env) {
  if (env.FIRESTORE_EMULATOR_HOST) return 'owner';
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp > now + 120) return cached.token;
  let sa;
  try { sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT); } catch { throw new ApiError(500, 'misconfigured', 'GOOGLE_SERVICE_ACCOUNT is not set.'); }
  const r = await fetch(sa.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await signJwt(sa, now) }),
  });
  if (!r.ok) throw new ApiError(502, 'storage_error', 'Could not sign in to Firestore.');
  const j = await r.json();
  cached = { token: j.access_token, exp: now + (j.expires_in || 3600) };
  return cached.token;
}

export function firestore(env) {
  const project = env.FIREBASE_PROJECT || 'dictask-hr';
  const root = `${env.FIRESTORE_EMULATOR_HOST ? 'http://' + env.FIRESTORE_EMULATOR_HOST : 'https://firestore.googleapis.com'}/v1/projects/${project}/databases/(default)/documents`;
  const call = async (method, url, body) => {
    let r;
    try { r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + await accessToken(env), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { if (e instanceof ApiError) throw e; throw new ApiError(502, 'storage_error', 'Could not reach Firestore.'); }
    if (r.ok) return r.status === 204 ? null : r.json();
    if (r.status === 404) return { notFound: true };
    if (r.status === 409) return { conflict: true };
    console.error('firestore', method, r.status, (await r.text()).slice(0, 300));
    throw new ApiError(502, 'storage_error', `Firestore failed (${r.status}).`);
  };
  return {
    async get(path) { const d = await call('GET', `${root}/${path}`); return d.notFound ? null : doc(d); },
    /** Creates the document; returns false if it already exists. */
    async create(col, id, data) { const d = await call('POST', `${root}/${col}?documentId=${encodeURIComponent(id)}`, { fields: encFields(data) }); return !d.conflict; },
    async set(path, data) { await call('PATCH', `${root}/${path}`, { fields: encFields(data) }); },
    async del(path) { await call('DELETE', `${root}/${path}`); },
    /** Every document in a collection (up to 2000). */
    async list(col) {
      const out = []; let token = '';
      do {
        const d = await call('GET', `${root}/${col}?pageSize=300${token ? '&pageToken=' + encodeURIComponent(token) : ''}`);
        if (d.notFound) break;
        out.push(...(d.documents || []).map(doc)); token = d.nextPageToken || '';
      } while (token && out.length < 2000);
      return out;
    },
    /** Documents in `col` (e.g. users/u/api_links) whose `field` equals a string. */
    async whereEq(col, field, value) {
      const i = col.lastIndexOf('/');
      const d = await call('POST', `${root}/${col.slice(0, i)}:runQuery`, { structuredQuery: { from: [{ collectionId: col.slice(i + 1) }], where: { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: { stringValue: value } } }, limit: 5 } });
      return (d.notFound ? [] : d).filter((x) => x.document).map((x) => doc(x.document));
    },
  };
}
