# PharmaCare Record

A simple record book for community pharmacies: document every consultation,
prescription intervention, screening and referral so it can be used as
evidence and to claim payment.

## What it does

- **One-page consultation form** — complaint, history, danger signs asked about,
  measurements, assessment, medicines supplied, advice, referral, follow-up, fees.
- **Prescription interventions** — the problem found, what you did, whether the
  prescriber was contacted and what they said.
- **Locked records** — once saved, a record cannot be edited or deleted (the
  database itself refuses). Corrections are added as dated, signed addenda.
- **Tamper evidence** — every record gets a SHA-256 fingerprint and every action
  (logins, saves, claim updates, exports) goes into a hash-chained audit log.
  *Settings → Run integrity check* re-verifies everything.
- **Named accounts** — each record carries the name and registration number of
  the person who wrote it, plus the time it was written (late entries are flagged).
- **Claims** — filter by date / payer / status, track submitted–paid–rejected,
  print a statement, download a CSV that opens in Excel.
- **Printable record** — any record prints (or saves to PDF) with signature lines.
- **Evidence** — a daily outside timestamp of the audit seal, attachments and an
  optional on-screen patient signature, and a court-style evidence bundle per record.
- **Safety** — follow-up dates with a dashboard list, allergy warnings before saving,
  and a suspected adverse drug reaction report (clinical lists are DRAFT until a
  pharmacist approves them in Settings).
- **Money** — a price list, rejected claims with reasons and resubmission, money
  owed by age, and a one-page monthly report for the owner.
- **Privacy and security** — two-step sign-in for administrators, sign-out after
  30 idle minutes (unsaved typing is kept), a patient's copy, and an access log.
- **Backups** — a daily copy into a folder you choose (e.g. a USB drive), each one
  test-restored at once; the dashboard warns if backups stop.

## Condition templates

The new-record form offers templates for common conditions: fever / suspected
malaria, cough and cold, diarrhoea, urinary symptoms, headache, skin rash, blood
pressure checks and blood glucose checks. Picking one fills in the questions to
ask and the standard advice, and shows a checklist of danger signs, each marked
**Absent** or **Present**. The record keeps which template was used and every
danger-sign answer (unanswered ones are recorded as "not asked").

**The templates are drafts.** They were written from general guidance, not from
your national Standard Treatment Guidelines. A pharmacist must check each one in
*Settings → Consultation templates* and approve it. Approval is recorded under
the pharmacist's name and registration number; staff accounts and accounts
without a registration number cannot approve. Until then the form and the saved
record both say "Draft".

The templates live in `templates/conditions.json`. Edit that file to change
them (the app will refuse to start, with a message saying what is wrong, if
the file is broken). Changing anything in a template sends it back to draft.

## Patient SMS confirmation

When a record is saved, the app can text the patient: the pharmacy's name, the
date and time of the visit, the record reference and the pharmacy's phone. It
never names the illness or medicines, because phones are often shared. A tick
box on the form controls it (ticked when the patient has a phone number; untick
if the patient says no), and the patient's choice is part of the locked record.

Every message is kept in a log that cannot be edited or deleted, with its
delivery status, and the integrity check covers it. Failed messages are retried
automatically every 2 minutes, up to 5 times, and can be retried by hand.

**The app is in test mode:** messages are written and recorded but not sent.
Real sending needs an account with an SMS company; adding one is a single entry
in `lib/sms.js`. Set the country calling code (233 for Ghana) in Settings.

## Claim files for each insurer or company scheme

Every insurer and company scheme wants claims in its own layout. In
**Settings → Insurers and company schemes** the administrator adds each one
and chooses the columns of its claim file: what each column contains, its
order, its heading, the date format, and any fixed text such as a provider
code. Records are matched by the insurer / scheme name typed on them; add the
other spellings staff use, so that no claim is missed. A name can belong to
only one payer, so no record can be claimed twice.

On the **Claims** page, pick the payer and the dates to get:
- a spreadsheet (CSV, opens in Excel) in that payer's layout;
- a printable claim sheet with column totals, a declaration, and spaces for
  the pharmacist's signature and the pharmacy stamp;
- a button to mark those claims as submitted once they are sent.

Company schemes start with columns that leave out complaints, diagnoses and
medicines, because an employer normally should not see them. The editor
warns if they are added back. Each export is written to the audit log.

## Run it on a pharmacy computer

1. Install Node.js 22.13 or newer from https://nodejs.org (one time).
2. Double-click `start.bat` (Windows), or run `node server.js`.
3. Open http://localhost:3000 and complete the first-time setup.

`start.bat` stores everything in `C:\PharmaCareData`, deliberately outside OneDrive
so patient data is not uploaded or damaged by syncing. (Running `node server.js`
directly uses a `data` folder next to the app instead, unless `DATA_DIR` is set.)
**Back that folder up** (or use *Settings → Download backup*) — it is the only
copy of your records.

To use it from other computers or tablets in the same pharmacy, start it with
`HOST=0.0.0.0` and open `http://<that-computer's-IP>:3000` on the others.

### Demo mode

Double-click `demo.bat` (or `node demo.js`) for a separate database filled with
made-up patients, at http://localhost:3001. The sign-in is printed in the window.
To refresh the demo data, close it and delete the `PharmaCareDemo` folder in
your user folder.

### Tests

    npm test

## Run it in the cloud

It is one small Node server with one SQLite file, so any host that gives you a
**persistent disk** works (Render, Railway, Fly.io, a small VPS). A `Dockerfile`
is included:

    docker build -t pharmacare .
    docker run -p 3000:3000 -v pharmacare-data:/data pharmacare

Requirements for a cloud deployment:

- Mount a persistent volume at `/data` (otherwise records vanish on redeploy).
- Serve it over **HTTPS** (all the hosts above do this for you).
- Hosts without a persistent disk (e.g. serverless platforms) are not suitable as-is.
- Run **one copy only**: the database is a single SQLite file.
- Mount a second volume at `/backups` (ideally a different disk) for the daily backups.
- The host's health check can call `/api/health`.

Nothing is deployed yet: these are ready for when you choose a host.

| Variable        | Default          | Meaning                                                             |
|-----------------|------------------|---------------------------------------------------------------------|
| `PORT`          | `3000`           | Port to listen on                                                   |
| `HOST`          | `127.0.0.1`      | `0.0.0.0` to accept other devices                                   |
| `DATA_DIR`      | `./data`         | Where the database lives                                            |
| `BACKUP_DIR`    | (Settings)       | Daily backup folder; overrides the one chosen in Settings          |
| `COOKIE_SECURE` | off (`1` in Docker) | `1` behind HTTPS: HTTPS-only sign-in cookie and HSTS             |
| `TZ`            | computer's zone (`Africa/Accra` in Docker) | Dates on records, claims and backups     |
| `TSA_URLS`      | DigiCert, Sectigo | Outside timestamp services, comma-separated, or `off`             |
| `TEMPLATES_FILE`| `templates/conditions.json` | Condition templates file                                 |

Command-line helpers (run in the app folder, with the same `DATA_DIR`):

    node server.js --check-backup <file>   # test a backup without restoring it
    node server.js --reset-2fa <username>  # lost phone and recovery codes

## Using records as evidence — good habits

- One account per person. Never share logins.
- Record at the time of the consultation, not at the end of the week.
- Run the integrity check now and then and note the **seal** somewhere outside
  the system (a bound book, an email to yourself). That is what lets you prove
  that older records were not rewritten later.
- Keep off-site backups.
- Patient records are confidential health data. Check what your regulator and
  data-protection law require (registration, retention period, patient access).
