// Prints a new Dictask API key and the API_KEYS entry to store (only the hash is stored, never the key).
// Usage: node scripts/new-key.mjs <owner> <groqKey>
import { randomBytes, createHash } from 'node:crypto';
const [owner = 'me', groqKey = 'gsk_...'] = process.argv.slice(2);
const key = 'dk_live_' + randomBytes(24).toString('base64url');
const hash = createHash('sha256').update(key).digest('hex');
console.log('Key (give to the client, shown once):\n' + key + '\n');
console.log('API_KEYS entry:\n' + JSON.stringify({ [hash]: { owner, groqKey, scopes: ['parse'] } }));
