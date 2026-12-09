# HANDOFF: PharmaCare Record

Community pharmacy consultation records: locked, named, timed and sealed, for evidence and claims.
Plain Node.js 22.13+ with built-in SQLite, no dependencies. Repo: github.com/kayAkojo/pharmacare-record (private).

## What's working (2026-12-09, updated after SMS)
- Records, patients, addenda, claims tracking, CSV export, printing, integrity check, backups.
- Condition templates (8, all DRAFT) with a danger-sign checklist; pharmacist approval in Settings,
  tied to the template's exact content. Content lives in `templates/conditions.json`.
- Patient SMS confirmation in TEST MODE (recorded, not sent): no illness in the text, tick box on the form,
  locked message log covered by the integrity check, automatic retries. Real sending needs an SMS company account.
- Demo mode: `demo.bat` → http://localhost:3001 with made-up data (separate database).
- Pitch deck: claude.ai artifact "PharmaCare Record — Pitch to Pharmacy Owners" (16 slides).
- Tests: `npm test` (9 tests: template and SMS rules + full API runs on a throwaway database).

## Waiting on the owner
- A pharmacist must check all 8 templates against the national treatment guidelines and approve them.
  Numbers to check first: BP 180/110 and 140/90 (pregnancy), glucose below 4.0 and above 15 mmol/L,
  fever over 7 days, cough over 3 weeks, high fever over 3 days, diarrhoea over 3 days, baby ages.
- Deck placeholders: presenter name/date, price or pilot offer, contact details.
- Cloud deployment: on hold (Railway was the plan; needs the owner's sign-in).

## Next ideas, in order
Pick an SMS company and add it to lib/sms.js · payer-specific claim exports · outside timestamp for the daily seal ·
hosted version with automatic off-site backups and two-step sign-in.
