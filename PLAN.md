# PharmaCare Record: the next 20 steps (one long stretch)

Written 2026-12-09. Nothing here costs money: no paid services, no API credit.
Every step ends with tests passing, a commit, and a line in the report.

## A. A safety net first
1. **Repeatable browser check.** A script that runs a pharmacist's whole day in the
   browser (sign in, record, template, SMS, claim file, print) and saves screenshots.
   It runs after every later step, so nothing that worked can quietly break.

## B. Stronger evidence (the main selling point)
2. **Outside timestamp for the daily seal.** Once a day the app sends only the seal
   (a fingerprint, no patient data) to a free public timestamp service and keeps the
   signed receipt. This proves in court that records existed on that date.
3. **Evidence pack for one record.** One printable bundle for a lawyer: the record,
   addenda, audit trail, fingerprint, the timestamp receipt, and plain-language
   instructions on how anyone can check that it was never changed.
4. **Attachments.** A photo or scan of a prescription, lab result or referral letter,
   added to a record, fingerprinted and locked like the record itself.
5. **Patient signature on screen.** On a tablet or touch screen, the patient signs to
   show consent; the signature is part of the locked record.

## C. Patient safety
6. **Follow-ups due.** Records with a follow-up date appear in a "due today / overdue"
   list on the dashboard; the pharmacist closes each one with a dated addendum.
7. **Allergy warning.** Warns when a medicine being supplied matches an allergy on
   the patient's file (e.g. penicillin and amoxicillin). The medicine groups ship as a
   DRAFT for a pharmacist to approve, like the templates.
8. **Adverse drug reaction report.** A form to record a suspected side effect and print
   it for the national reporting system. Fields stay flagged until checked against the
   official form.

## D. Money
9. **Price list.** Set a fee for each type of service once; the form fills it in.
10. **Rejected claims.** Record the reason, fix and resubmit, and keep the history.
11. **Ageing report.** Money owed by each payer, split into 0–30, 31–60, 61–90 and
    90+ days, so the owner knows whom to chase.
12. **Monthly owner report.** One printable page for the business owner: consultations,
    value, claims paid and outstanding by payer, work by each pharmacist, referrals.

## E. Accounts and security
13. **Two-step sign-in** for administrators, with a free phone authenticator app.
14. **Automatic sign-out** after a set idle time, for shared counter computers.
15. **Patient's own copy and access log.** Print everything held about a patient on
    request, and show who opened their file and when (data protection law).

## F. Running it in a real pharmacy
16. **Automatic daily backup** to a second place (e.g. a USB drive), keeping 30 days,
    with a restore test so we know the backups actually work.
17. **Starts with the computer.** The app starts by itself when the PC is switched on,
    with a desktop shortcut and a clear message if it isn't running.
18. **Tablet and phone pass.** Every screen checked at tablet and phone size, with
    large tap targets, for counter use.
19. **Cloud-ready (not deployed).** Prepare the secure settings a hosted version needs
    (secure cookies, HTTPS, limits), so going online later is one short job.

## G. Finish
20. **Update the pitch deck and the demo** with everything above (SMS, templates,
    claim files, evidence pack, owner report), then a final full check and handoff.

## Owner's decisions (2026-12-09)
- Step 2: yes, send the daily fingerprint only to a free public timestamp service.
- Step 5: build the on-screen signature, optional (finger or mouse; record says "not signed" if skipped).
- Step 13: two-step sign-in required for administrators only.
- Step 14: sign out after 30 minutes idle (changeable in Settings); keep unsaved text.
- Step 16: backup goes to a folder chosen in Settings (usually a USB drive), keep 30 days, warn on dashboard.
- Step 3 look: court bundle with an index page, each item a lettered exhibit on its own page.
- Step 12 look: a row of key numbers, then plain tables by payer and pharmacist, one page.
- Step 6 look: a Follow-ups card on the dashboard, grouped Overdue / Today / This week, with Done buttons.

## Decisions asked once, before starting
- Step 2: OK to send the daily fingerprint (no patient data) to a free public timestamp service?
- Step 5: Do your pharmacies have touch screens or tablets? (If not, I skip step 5.)
- Step 13: Two-step sign-in for administrators only, or for everyone?
- Step 14: How long before an idle screen signs out (5, 15 or 30 minutes)?
- Step 16: Where should the second backup go (USB drive, another folder, both)?
- Looks: the evidence pack, the owner report and the follow-ups list. I'll show
  mockups to choose from, all in the same round of questions.

## Rules for the stretch
- Commit after every step and push at the end. No check-ins unless something is blocked.
- If a step fails twice, I note it under "Blocked: your call" and move on.
- Clinical content (allergy groups, reaction form fields) stays labelled DRAFT.
- Report at the end: what's done, the evidence (test counts, screenshots), what's
  waiting on you.
