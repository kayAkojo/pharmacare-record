'use strict';
/*
 * DEMO MODE — for sales presentations.
 *
 * Starts PharmaCare Record on its own port with a separate database that is
 * pre-filled with made-up patients and records. It never touches real data.
 *
 *   node demo.js      (or double-click demo.bat)   ->  http://localhost:3001
 *
 * To reset the demo, close it and delete the PharmaCareDemo folder in your
 * user folder; the next start fills it again.
 */
const os = require('node:os');
const path = require('node:path');

process.env.DATA_DIR ||= path.join(os.homedir(), 'PharmaCareDemo');
process.env.PORT ||= '3001';
const BASE = `http://127.0.0.1:${process.env.PORT}`;

// Demo sign-in. Everything in this database is fictional.
const LOGIN = { username: 'demo', password: 'PharmacyDemo2026' };

require('./server.js');

let cookie = '';
async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', cookie },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${url}: ${data.error}`);
  return data;
}

const at = (daysAgo, hour, minute) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d > new Date() ? new Date(Date.now() - 60000).toISOString() : d.toISOString();
};

// A date this many days from today (negative = in the past), for follow-up dates.
const ahead = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toLocaleDateString('en-CA'); };

const PATIENTS = [
  { full_name: 'Abena Owusu', dob: '1991-04-12', sex: 'Female', phone: '024 000 0101', allergies: 'None known', conditions: '', insurer: 'Unity Health Plan', insurance_no: 'UHP-204418' },
  { full_name: 'Kwame Boateng', dob: '1962-09-03', sex: 'Male', phone: '020 000 0102', allergies: 'Sulfa drugs', conditions: 'Hypertension, type 2 diabetes', insurer: 'Unity Health Plan', insurance_no: 'UHP-118722' },
  { full_name: 'Esi Mensah', dob: '2021-01-20', sex: 'Female', phone: '055 000 0103', allergies: 'Penicillin', conditions: '', insurer: '', insurance_no: '' },
  { full_name: 'Yaw Darko', dob: '1984-11-30', sex: 'Male', phone: '027 000 0104', allergies: 'None known', conditions: 'Asthma', insurer: 'Premier Mutual', insurance_no: 'PM-77301' },
  { full_name: 'Akosua Frimpong', dob: '1996-06-18', sex: 'Female', phone: '050 000 0105', allergies: 'None known', conditions: '', insurer: 'Premier Mutual', insurance_no: 'PM-80456' },
  { full_name: 'Nana Agyeman', dob: '1955-02-07', sex: 'Male', phone: '026 000 0106', allergies: 'None known', conditions: 'Hypertension', insurer: 'Volta Bottling staff scheme', insurance_no: 'VB-0412' },
];

// Made-up insurers and a company scheme, each with its own claim-file columns.
const PAYER_SETUP = [
  { name: 'Unity Health Plan', kind: 'insurer', aliases: ['Unity'] },
  { name: 'Premier Mutual', kind: 'insurer', aliases: ['Premier Mutual Health'], layout: { date_format: 'YYYY-MM-DD', columns: [
    { field: 'fixed', heading: 'Provider code', value: 'GCP-0001' }, { field: 'member_no', heading: 'Member ID' }, { field: 'patient_name', heading: 'Member name' },
    { field: 'date', heading: 'Service date' }, { field: 'assessment', heading: 'Diagnosis' }, { field: 'medicines', heading: 'Items' },
    { field: 'total', heading: 'Claim amount' }, { field: 'ref', heading: 'Pharmacy ref' }] } },
  { name: 'Volta Bottling staff scheme', kind: 'employer', aliases: ['Volta Bottling'] },
];

// p = index into PATIENTS; claim = status to set afterwards.
const RECORDS = [
  { p: 1, when: at(12, 10, 15), type: 'Health screening / monitoring', complaint: 'Monthly blood pressure and glucose check', bp: '158/96', glucose: '9.4 mmol/L random', red_flags: 'None', red_flags_screened: true,
    assessment: 'BP above target on current treatment. Reports missing evening doses.', advice: 'Adherence counselling. Pill box provided. Reduce salt. Return in 2 weeks for re-check.', follow_up: 'Re-check BP in 2 weeks', follow_up_date: ahead(2), outcome: 'Advice only — no medicine supplied', minutes: 15, fee_consult: 25, payer: 'Insurance', claim: 'Paid' },
  { p: 3, when: at(9, 16, 40), type: 'Prescription intervention', complaint: 'Presented prescription for a beta-blocker', rx_prescriber: 'Dr. A. (clinic locum)', rx_facility: 'Ridge Family Clinic', rx_problem_type: 'Allergy / contraindication',
    rx_problem: 'Propranolol 40 mg prescribed for a patient with asthma on record. Non-selective beta-blockers can trigger bronchospasm.', rx_action: 'Did not dispense. Phoned prescriber and explained the asthma history.', rx_prescriber_contacted: true,
    rx_response: 'Prescriber agreed and changed the prescription to amlodipine 5 mg daily by phone at 16:55; written prescription to follow.', assessment: 'Potentially serious harm avoided.',
    medicines: [{ name: 'Amlodipine', strength: '5 mg tablets', directions: 'One daily', qty: '30' }], advice: 'Explained the change and why. Advised to keep reliever inhaler available.', outcome: 'Prescription clarified and dispensed', minutes: 25, fee_consult: 40, fee_medicines: 36, payer: 'Insurance', claim: 'Submitted' },
  { p: 5, when: at(6, 9, 5), type: 'Referral', complaint: 'Chest tightness on walking for two days, worse this morning', duration: '2 days', history: 'Radiates to left arm. Sweating. Known hypertension.', bp: '176/104', pulse: '108', red_flags: 'Exertional chest pain radiating to arm, sweating, raised BP and pulse', red_flags_screened: true,
    assessment: 'Possible acute cardiac event. Not suitable for pharmacy management.', advice: 'Advised not to drive. Family member called. No medicine supplied.', referred: true, referral_to: 'Regional Hospital emergency department', referral_reason: 'Suspected cardiac chest pain — immediate',
    outcome: 'Referred', minutes: 12, fee_consult: 0, payer: 'No charge' },
  { p: 4, template: 'urinary', when: at(3, 14, 20), type: 'Minor ailment consultation', complaint: 'Burning when passing urine, going more often', duration: '1 day', history: 'No fever, no back pain, no blood in urine. Not pregnant (asked).', pregnancy: 'Asked — neither', allergy_check: 'Asked — none known', red_flags: 'None', red_flags_screened: true,
    assessment: 'Uncomplicated lower urinary tract symptoms.', medicines: [{ name: 'Nitrofurantoin', strength: '100 mg MR capsules', directions: 'One twice daily with food for 3 days', qty: '6' }],
    advice: 'Drink plenty of fluids. Return or see a doctor if fever, back pain or no improvement in 48 hours.', follow_up: 'Phone to check the symptoms have settled', follow_up_date: ahead(-1), outcome: 'Treated at pharmacy', minutes: 10, fee_consult: 30, fee_medicines: 42, payer: 'Insurance', claim: 'Submitted' },
  { p: 0, when: at(1, 11, 30), type: 'Medication review / counselling', complaint: 'Started oral contraceptive last month; nausea and missed two pills', history: 'Takes pill at varying times. No other medicines.', pregnancy: 'Asked — neither', red_flags: 'None', red_flags_screened: true,
    assessment: 'Side effects likely related to timing. Missed-pill rules not understood.', advice: 'Take at bedtime with a snack. Missed-pill rules explained and written down. Phone reminder set.', follow_up: 'Review at next supply', outcome: 'Advice only — no medicine supplied', minutes: 15, fee_consult: 25, payer: 'Insurance' },
  { p: 2, template: 'cough-cold', when: at(0, 8, 45), informant: 'Parent / caregiver', type: 'Minor ailment consultation', complaint: 'Mother reports fever and runny nose since last night', duration: '1 day', history: 'Eating and drinking. Playing normally. No rash, no vomiting, no fast breathing.', temp: '38.1', weight: '16', allergy_check: 'Mother confirms penicillin allergy', red_flags: 'None', red_flags_screened: true,
    assessment: 'Likely viral upper respiratory infection. No antibiotic indicated.', medicines: [{ name: 'Paracetamol', strength: '120 mg/5 mL suspension', directions: '10 mL every 6 hours when needed, max 4 doses a day', qty: '100 mL' }],
    advice: 'Fluids and rest. Explained why an antibiotic is not needed. Return immediately if fast breathing, not drinking, drowsy or fever beyond 3 days.', follow_up: 'Phone the mother to check the fever has gone', follow_up_date: ahead(3), outcome: 'Treated at pharmacy', minutes: 10, fee_consult: 20, fee_medicines: 18, payer: 'Cash' },
  { p: 1, template: 'bp-check', when: at(0, 10, 10), type: 'Health screening / monitoring', complaint: 'Two-week blood pressure re-check', bp: '138/86', glucose: '7.1 mmol/L fasting', red_flags: 'None', red_flags_screened: true,
    assessment: 'Improved since last visit. Now taking evening doses with pill box.', advice: 'Continue. Praised adherence. Next check in one month.', follow_up: 'Re-check in 1 month', follow_up_date: ahead(30), outcome: 'Advice only — no medicine supplied', minutes: 10, fee_consult: 25, payer: 'Insurance' },
  { p: 5, template: 'bp-check', when: at(2, 15, 0), type: 'Health screening / monitoring', complaint: 'Blood pressure check after hospital discharge', bp: '142/88', red_flags: 'None', red_flags_screened: true,
    assessment: 'BP slightly above target; taking discharge medicines correctly.', advice: 'Continue discharge medicines. Keep hospital follow-up appointment.', follow_up: 'Re-check in 2 weeks', follow_up_date: ahead(12), outcome: 'Advice only — no medicine supplied', minutes: 10, fee_consult: 25, payer: 'Company scheme' },
  // A suspected adverse drug reaction, ready for the national report.
  { p: 4, when: at(4, 12, 30), type: 'Suspected adverse drug reaction', complaint: 'Itchy red rash on arms and chest two days after starting an antibiotic', red_flags: 'No swelling of face or lips, no breathing difficulty', red_flags_screened: true,
    assessment: 'Probable mild skin reaction to co-trimoxazole.', advice: 'Stop the antibiotic. Antihistamine for itch. Go to hospital at once if lips swell or breathing is difficult. Prescriber informed.',
    adr: { reaction: 'Widespread itchy red rash on arms and chest, no blisters', onset_date: ahead(-6), suspect_medicine: 'Co-trimoxazole', suspect_brand: 'Septrin', batch_no: 'DEMO-B123', dose: '960 mg twice daily', route: 'By mouth',
      start_date: ahead(-8), end_date: ahead(-4), indication: 'Urinary infection (clinic prescription)', outcome: 'Recovering', action: 'Medicine stopped', serious: [] },
    follow_up: 'Phone to check the rash is fading', follow_up_date: ahead(4), outcome: 'Other', minutes: 20, fee_consult: 0, payer: 'No charge' },
  // Older insurance claims still unpaid, for the money-owed report; one was rejected.
  { p: 0, when: at(41, 10, 0), type: 'Minor ailment consultation', complaint: 'Sore throat and mild fever for 2 days', assessment: 'Likely viral sore throat.', advice: 'Warm fluids, paracetamol. Return if worse or no better in 5 days.',
    medicines: [{ name: 'Paracetamol', strength: '500 mg tablets', directions: 'Two every 6 hours when needed', qty: '16' }], outcome: 'Treated at pharmacy', minutes: 10, fee_consult: 25, fee_medicines: 8, payer: 'Insurance', claim: 'Submitted' },
  { p: 3, when: at(73, 9, 30), type: 'Medication review / counselling', complaint: 'Inhaler technique review', assessment: 'Poor technique; corrected.', advice: 'Shown spacer use. Rinse mouth after steroid inhaler.',
    outcome: 'Advice only — no medicine supplied', minutes: 15, fee_consult: 30, payer: 'Insurance', claim: 'Rejected', claim_note: 'Member number missing on the claim' },
  { p: 1, when: at(96, 11, 0), type: 'Health screening / monitoring', complaint: 'Blood pressure check', bp: '150/92', assessment: 'Above target.', advice: 'Adherence and salt advice. Return in 2 weeks.',
    outcome: 'Advice only — no medicine supplied', minutes: 10, fee_consult: 25, payer: 'Insurance', claim: 'Submitted' },
];

async function seed() {
  for (let i = 0; i < 50; i++) {
    try { await call('GET', '/api/state'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  const state = await call('GET', '/api/state');
  if (state.setupNeeded) {
    await call('POST', '/api/setup', {
      pharmacy_name: 'Goodwill Community Pharmacy', pharmacy_address: '14 Market Road', pharmacy_phone: '030 000 0100', pharmacy_licence: 'DEMO-0001',
      currency: 'GHS', default_fee: '20', full_name: 'Ama Asante', licence_no: 'DEMO-PA-1234', ...LOGIN,
    });
    const ids = [];
    const tpls = await call('GET', '/api/templates');
    for (const p of PAYER_SETUP) await call('POST', '/api/payers', p);
    for (const p of PATIENTS) ids.push((await call('POST', '/api/patients', p)).id);
    for (const r of RECORDS) {
      const { p, when, claim, claim_note, template, ...fields } = r;
      const tpl = template && tpls.find((t) => t.id === template);
      if (tpl) {
        fields.template_id = tpl.id;
        fields.danger_checks = Object.fromEntries(tpl.danger_signs.map((s) => [s, 'absent']));
      }
      const patient = PATIENTS[p];
      const claimed = fields.payer === 'Insurance' || fields.payer === 'Company scheme';
      const out = await call('POST', '/api/encounters', {
        consent: true, sms_consent: !!patient.phone, sms_to: patient.phone, ...fields, patient_id: ids[p], encounter_at: when,
        insurer: claimed ? patient.insurer : '', insurance_no: claimed ? patient.insurance_no : '',
      });
      if (claim) {
        const total = (fields.fee_consult || 0) + (fields.fee_medicines || 0);
        await call('PUT', `/api/encounters/${out.id}/claim`, { status: claim, amount_paid: claim === 'Paid' ? total : 0, ...(claim_note ? { note: claim_note } : {}) });
      }
    }
    // A price list, and backups into a folder beside the demo database, so the dashboard shows no warning.
    const backups = path.join(process.env.DATA_DIR, 'demo-backups');
    require('node:fs').mkdirSync(backups, { recursive: true });
    await call('PUT', '/api/settings', { backup_dir: backups, service_fees: { 'Minor ailment consultation': 25, 'Prescription intervention': 40, 'Medication review / counselling': 25, 'Health screening / monitoring': 25, Referral: 0, 'Suspected adverse drug reaction': 0 } });
    await call('POST', '/api/backups/now');
    console.log('Demo data created.');
  }
  console.log(`\nDEMO MODE — open ${BASE.replace('127.0.0.1', 'localhost')}`);
  console.log(`Sign in with username "${LOGIN.username}" and password "${LOGIN.password}"\n`);
}

seed().catch((e) => console.error('Could not prepare demo data:', e.message));
