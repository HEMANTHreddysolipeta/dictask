// Prints a new Dictask API key and the API_KEYS entry to store (only the hash is stored, never the key).
// Usage: node scripts/new-key.mjs --owner "Acme CRM" --groq gsk_... --uid <Firebase uid> [--test] [--tz Asia/Kolkata] [--scopes parse,tasks]
// The uid is the account's id in Firebase console → Authentication → Users. Merge the printed entry into the API_KEYS secret.
import { randomBytes, createHash } from 'node:crypto';
const a = Object.fromEntries(process.argv.slice(2).reduce((acc, x, i, all) => (x.startsWith('--') ? [...acc, [x.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? true : all[i + 1]]] : acc), []));
const test = !!a.test;
const key = `dk_${test ? 'test' : 'live'}_` + randomBytes(24).toString('base64url');
const hash = createHash('sha256').update(key).digest('hex');
const entry = { owner: a.owner || 'me', groqKey: a.groq || undefined, uid: a.uid || undefined, tz: a.tz || undefined, scopes: (a.scopes || 'parse,tasks').split(',') };
console.log('Key (give to the client, shown once):\n' + key + '\n');
console.log('API_KEYS entry:\n' + JSON.stringify({ [hash]: entry }));
