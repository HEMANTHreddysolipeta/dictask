# Dictask API — build plan

Goal: let any CRM (including custom ones) and AI agents use Dictask's voice/text → tasks engine.
Constraints: **free only** (Firebase stays on Spark; no Cloud Functions). Never deploy, commit or push without asking.

## Stack
- **Cloudflare Workers** (free tier), folder `api/` in this repo, `wrangler dev` for local testing.
- Reuse **`desktop/src/logic.js`** as-is (pure ESM, no DOM): `buildParseRequest`, `readDrafts`, `draftToTask`, `matchList`, `guardPriorities`, etc. Don't fork it — import it.
- Groq: `gpt-oss-120b` → fallback `gpt-oss-20b` (same as `desktop/main.js` `parse` handler); Whisper for audio.
- Firestore project `dictask-hr` via REST with a service-account JWT stored as a Worker secret (only needed from step 2).

## Step 1 (DONE): `POST /v1/parse`
Stateless: text in → actions out. No Firestore writes.

Request:
```json
{ "text": "Call Ravi from Acme tomorrow at 5, send the proposal Friday, urgent",
  "timezone": "Asia/Kolkata",
  "context": {
    "contacts":   [{ "id": "c_812", "name": "Ravi Kumar", "company": "Acme" }],
    "open_tasks": [{ "id": "t_55", "title": "Send Acme proposal", "due": "2026-12-04" }],
    "lists": ["PGP"] } }
```
Response:
```json
{ "actions": [
  { "action": "add", "title": "Call Ravi", "due": "2026-12-04T17:00:00+05:30", "priority": "none",
    "list": null, "recurrence": "none", "remind_minutes_before": null, "links": { "contact_id": "c_812" } },
  { "action": "update", "task_id": "t_55", "due": "2026-12-05", "priority": "high" } ],
  "needs_review": false }
```
- Auth: `Authorization: Bearer dk_live_…`. Step 1 keeps keys in a Worker secret/KV map `sha256(key) → { owner, groqKey, scopes }`; a small `api/scripts/new-key.mjs` prints a new key. (In-app key creation comes later.)
- **Timezone:** Workers run in UTC. Compute "now" in the request's IANA timezone before calling `buildParseRequest`; return ISO 8601 with offset.
- **Context grounding (token saving):** send the model only contacts / open tasks whose words fuzzy-match the text (reuse `words`/`similar` ideas from logic.js); cap at 10 each. Open tasks only when an edit/complete/delete word is present. Map CRM ids ↔ short numbers like `buildParseRequest` already does.
- Contacts: add a `Contacts (n | name | company)` block to the prompt and a nullable `contact` number to the schema → `links.contact_id`.
- `needs_review: true` when any update/delete is returned or a contact match was ambiguous.
- Errors: JSON `{ error: { code, message } }`; 401 bad key, 400 bad input, 429 passthrough from Groq, 502 Groq failure.
- Limits: text ≤ 2,000 chars; context arrays ≤ 200 items.
- Test: `wrangler dev` + curl with 5 phrases (add, multi-add, edit, complete, Telugu-English translated text). No deploy.

## Steps 2–5 (DONE, tested on the Firestore emulator; live Firestore + deploy still pending, see api/README.md)
2. `GET/POST/PATCH/DELETE /v1/tasks` on Firestore `users/{uid}/tasks`, `external_id` + `metadata` fields, `Idempotency-Key`.
3. Webhooks: `task.created|updated|completed`, HMAC-SHA256 signature header, retries.
4. MCP server (Streamable HTTP, same Worker): `add_tasks_from_text`, `list_tasks`, `update_task`, `complete_task`, `delete_task`.
5. `POST /v1/parse` with audio (Whisper; translate mode for non-English), drop-in `<dictask-mic>` web component, OpenAPI spec + docs page, test keys.

## Known facts (don't re-discover)
- Parsing prompt ≈ 1.07K tokens fixed; open-task list is the main variable cost.
- Android equivalent logic: `app/src/main/java/com/hemanth/dictask/voice/Groq.kt` (keep behaviour identical).
- Firebase reset-email template can't be edited on this project (`EMAIL_TEMPLATE_UPDATE_NOT_ALLOWED`).
