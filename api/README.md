# Dictask API

Cloudflare Worker (free tier). Docs page: `GET /`, spec: `GET /openapi.json`, mic widget: `GET /dictask-mic.js`.
Endpoints: `POST /v1/parse` (text or audio, `?apply=true` to run actions on the account), `/v1/tasks`, `/v1/webhooks`, `POST /mcp`.
Task parsing reuses `desktop/src/logic.js` unchanged. Tasks live in Firestore `users/{uid}/tasks`, the same documents the apps use;
CRM extras (`external_id`, `metadata`) are kept apart in `users/{uid}/api_links`, webhooks in `api_webhooks`.

## Run locally (no cloud needed)
1. `npm install --include=optional`
2. Start the Firestore emulator (any folder with a firebase.json that sets firestore port 8190): `firebase emulators:start --only firestore --project dictask-hr`
3. `node scripts/new-key.mjs --owner me --groq gsk_... --uid U1 --tz Asia/Kolkata` → put the printed entry in `.dev.vars` as `API_KEYS={...}` plus `FIRESTORE_EMULATOR_HOST=127.0.0.1:8190` (see `.dev.vars.example`).
4. `npx wrangler dev --port 8821`, then `EMU=127.0.0.1:8190 BASE=http://localhost:8821 node test/api.test.mjs` (needs `.testkey` = a live key, `.testkey2` = a test key, both in `api/`).
   `node test/jwt.test.mjs` checks the service-account signing, `node test/rules.test.mjs` the Firestore rules (emulator), `node test/appkeys.test.mjs` app-made keys, and `node test/live.test.mjs` the deployed API (see the file header).

## Go live (not done yet)
1. Firebase console → Project settings → Service accounts → generate a key for `dictask-hr`. Never commit it.
2. `wrangler secret put GOOGLE_SERVICE_ACCOUNT` (paste the JSON) and `wrangler secret put API_KEYS`.
   The uid in each key entry is the account's id in Firebase console → Authentication → Users.
3. `wrangler deploy`. Free-tier limits: 100k requests/day; webhook retries run inside the request's `waitUntil`.

Keys: `dk_live_…` acts on the real account, `dk_test_…` on an isolated copy (`test-<uid>`). Only the SHA-256 of a key is stored.
