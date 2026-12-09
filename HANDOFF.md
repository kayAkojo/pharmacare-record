# HANDOFF: PharmaCare Record

Community pharmacy consultation records: locked, named, timed and sealed, for evidence and claims.
Plain Node.js 22.13+ with built-in SQLite, no dependencies. Repo: github.com/kayAkojo/pharmacare-record (public since 2026-12-09, entered in Anthropic's
Claude Student Builds form; history was scanned for secrets and personal details first: clean).
Never commit real patient data, keys or `.env` files: anyone can read this repo.
The 20-step plan is in PLAN.md; all 20 steps are done (2026-12-09).

## What's working (2026-12-09)
- **Records:** patients, locked records, addenda, attachments (photos/PDF), optional on-screen patient signature,
  printing, integrity check. Every record is fingerprinted and the audit log is hash-chained.
- **Evidence:** daily outside timestamp of the audit seal (DigiCert, then Sectigo; fingerprint only is sent);
  a court-style evidence bundle per record (index + exhibits A–F, each on its own page).
- **Clinical (all DRAFT until a pharmacist approves in Settings):** 8 condition templates with danger-sign
  checklists; allergy warning groups (warns while typing, must be confirmed to save, kept in the record);
  suspected adverse drug reaction record + printable report (headings to check against the national form).
- **Follow-ups:** due date on a record; dashboard card Overdue / Today / This week with Done (adds a dated note).
- **Money:** price list per type; claims tracking; claim files per insurer / company scheme (layout editor,
  spreadsheet + printable sheet); rejected claims need a reason and can be resubmitted; claim history;
  money owed by age (0–30 / 31–60 / 61–90 / 90+); one-page monthly owner report (admins).
- **Patients:** SMS confirmation in TEST MODE; a plain-language patient's copy; an access log of who opened
  or changed each patient's file (admins).
- **Security:** two-step sign-in (phone code) for administrators with 10 recovery codes; sign-out after
  30 minutes idle (Settings, 5–240) keeping unsaved typing for the same person.
- **Running:** daily backup into a folder set in Settings (keeps 30; each copy is test-restored at once;
  dashboard warns when off, failing or over 2 days old). Desktop icon + start with Windows via
  `scripts/windows/install-shortcuts.ps1` (run on the owner's computer 2026-12-09). Phone and tablet pass:
  12 pages at 375 and 768 px, no sideways scrolling, every tap target at least 40 px.
- **Cloud-ready, not deployed:** COOKIE_SECURE, BACKUP_DIR, TZ, health check, Docker volumes (README table).
- **Demo mode:** `demo.bat` → http://localhost:3001, made-up data showing every feature.
- **Checks:** `npm test` (47 tests) and `npm run check` (15-step browser check driving Edge, screenshots in `.shots/`).

## Waiting on the owner
- A pharmacist must check and approve: the 8 templates, the allergy warning list (add local brand names).
- Check the adverse reaction report headings against the current national form.
- Choose a backup folder (USB drive; turn on BitLocker for it, since backups hold patient records).
- Turn on two-step sign-in for the administrator account.
- Real claim forms from each insurer / company scheme, to set up their layouts.
- An SMS company account (sending is test mode only).
- Deck placeholders: presenter name/date, price or pilot offer, contact details.
- Cloud hosting: on hold (needs the owner's sign-in to a host).

## Command-line helpers (in the app folder, with the same DATA_DIR)
- `node server.js --check-backup <file>`: test a backup without restoring it.
- `node server.js --reset-2fa <username>`: lost phone and recovery codes.

## Next ideas, in order
Pick an SMS company and add it to lib/sms.js · set up real payers' layouts from their forms · a QR code for
two-step set-up (now a typed key) · hosted version with off-site backups.
