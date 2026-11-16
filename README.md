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

| Variable   | Default      | Meaning                                   |
|------------|--------------|-------------------------------------------|
| `PORT`     | `3000`       | Port to listen on                         |
| `HOST`     | `127.0.0.1`  | `0.0.0.0` to accept other devices         |
| `DATA_DIR` | `./data`     | Where the database lives                  |

## Using records as evidence — good habits

- One account per person. Never share logins.
- Record at the time of the consultation, not at the end of the week.
- Run the integrity check now and then and note the **seal** somewhere outside
  the system (a bound book, an email to yourself). That is what lets you prove
  that older records were not rewritten later.
- Keep off-site backups.
- Patient records are confidential health data. Check what your regulator and
  data-protection law require (registration, retention period, patient access).
