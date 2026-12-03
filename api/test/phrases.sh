#!/usr/bin/env bash
# Runs the 5 step-1 phrases against `wrangler dev`. Key: api/.testkey (from scripts/new-key.mjs).
URL=${URL:-http://localhost:8787/v1/parse}; KEY=$(cat "$(dirname "$0")/../.testkey")
CTX='{"contacts":[{"id":"c_812","name":"Ravi Kumar","company":"Acme"},{"id":"c_900","name":"Sita Rao","company":"Globex"}],
"open_tasks":[{"id":"t_55","title":"Send Acme proposal","due":"2026-12-04"},{"id":"t_56","title":"Pay electricity bill","due":"2026-12-03T18:00:00+05:30"},{"id":"t_57","title":"Book dentist appointment"}],"lists":["PGP"]}'
for T in \
  "Buy milk tomorrow morning" \
  "Call Ravi from Acme tomorrow at 5, send the proposal Friday, urgent" \
  "Move the dentist appointment to next Monday at 11" \
  "I paid the electricity bill, mark it done" \
  "Repu evening Sita ki call cheyyali, and add PGP assignment submit by Sunday"; do
  echo "== $T"
  curl -s -X POST "$URL" -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
    -d "{\"text\":\"$T\",\"timezone\":\"Asia/Kolkata\",\"context\":$CTX}"; echo
done
