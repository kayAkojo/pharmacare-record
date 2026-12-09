'use strict';
// Patient-safety rules: allergy warnings and the suspected adverse drug reaction (ADR) report.
// Pure functions, testable without a database.
//
// NEEDS_CLINICAL_REVIEW: the allergy groups below are a DRAFT written by software. A pharmacist must
// check them against local formularies and brand names, then approve them in Settings. Until then
// every warning says "draft list". Any change to the list sends it back to draft.

const crypto = require('node:crypto');
const { canonical } = require('./templates.js');

const ALLERGY_GROUPS = [
  { id: 'penicillins', name: 'Penicillins',
    allergy_words: ['penicillin', 'penicillins', 'amoxicillin', 'amoxil', 'ampicillin', 'augmentin'],
    medicines: ['penicillin', 'amoxicillin', 'amoxil', 'ampicillin', 'ampiclox', 'cloxacillin', 'flucloxacillin', 'co-amoxiclav', 'augmentin', 'phenoxymethylpenicillin', 'benzylpenicillin', 'benzathine', 'piperacillin'] },
  { id: 'cephalosporins', name: 'Cephalosporins (possible cross-reaction with penicillin)',
    allergy_words: ['penicillin', 'penicillins', 'cephalosporin', 'cephalosporins', 'cefuroxime', 'ceftriaxone', 'cefixime', 'cephalexin', 'cefalexin'],
    medicines: ['cefuroxime', 'zinnat', 'ceftriaxone', 'cefixime', 'cephalexin', 'cefalexin', 'cefpodoxime', 'cefadroxil', 'cefotaxime', 'ceftazidime'] },
  { id: 'sulfonamides', name: 'Sulfonamides ("sulfa")',
    allergy_words: ['sulfa', 'sulpha', 'sulfonamide', 'sulphonamide', 'sulfonamides', 'co-trimoxazole', 'cotrimoxazole', 'septrin', 'bactrim'],
    medicines: ['co-trimoxazole', 'cotrimoxazole', 'septrin', 'bactrim', 'sulfamethoxazole', 'sulphamethoxazole', 'sulfadoxine', 'fansidar', 'sulfasalazine', 'sulphasalazine', 'sulfadiazine'] },
  { id: 'nsaids', name: 'Aspirin and anti-inflammatory painkillers (NSAIDs)',
    allergy_words: ['aspirin', 'nsaid', 'nsaids', 'ibuprofen', 'diclofenac', 'naproxen', 'anti-inflammatory', 'anti-inflammatories'],
    medicines: ['aspirin', 'ibuprofen', 'brufen', 'diclofenac', 'cataflam', 'voltaren', 'naproxen', 'piroxicam', 'mefenamic', 'ponstan', 'indomethacin', 'ketoprofen', 'meloxicam', 'celecoxib', 'aceclofenac'] },
  { id: 'macrolides', name: 'Macrolide antibiotics',
    allergy_words: ['macrolide', 'macrolides', 'erythromycin', 'azithromycin', 'clarithromycin'],
    medicines: ['erythromycin', 'azithromycin', 'zithromax', 'clarithromycin'] },
  { id: 'quinolones', name: 'Quinolone antibiotics',
    allergy_words: ['quinolone', 'quinolones', 'fluoroquinolone', 'ciprofloxacin', 'levofloxacin', 'ofloxacin'],
    medicines: ['ciprofloxacin', 'cipro', 'levofloxacin', 'ofloxacin', 'norfloxacin', 'moxifloxacin'] },
  { id: 'opioids', name: 'Opioid painkillers',
    allergy_words: ['codeine', 'opioid', 'opioids', 'tramadol', 'morphine'],
    medicines: ['codeine', 'co-codamol', 'tramadol', 'morphine', 'pethidine', 'dihydrocodeine'] },
];

const LIST = { id: 'allergy-groups', name: 'Allergy warning groups', hash: '' };
LIST.hash = crypto.createHash('sha256').update(canonical(ALLERGY_GROUPS)).digest('hex');

// Only a text that says nothing but "no allergies" counts as none ("No known allergies except penicillin" does not).
const NO_ALLERGY = /^\s*(asked\W+)?(none|nil|no|nka|nkda|none known|nil known|no known (drug )?allerg(y|ies)|not known|denies( any)?( allergies)?)\s*\.?\s*$/i;
const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]+/g, ' ').trim();
const hasWord = (text, w) => (' ' + words(text) + ' ').includes(' ' + w + ' ') || words(text).split(' ').some((t) => t.startsWith(w) && w.length >= 6);

/**
 * Warnings for medicines that may clash with the allergies written down.
 * `allergyTexts`: what is on the patient's file and what was confirmed today.
 * Returns [{ medicine, group, reason }], one per medicine and group.
 */
function allergyAlerts(allergyTexts, medicines) {
  const texts = allergyTexts.map((t) => String(t || '')).filter((t) => t.trim() && !NO_ALLERGY.test(t));
  if (!texts.length) return [];
  const allergy = texts.join(' ; ');
  const out = [];
  for (const m of medicines) {
    const name = String(m.name || m || '');
    if (!name.trim()) continue;
    const seen = new Set();
    for (const g of ALLERGY_GROUPS) {
      const trigger = g.allergy_words.find((w) => hasWord(allergy, w));
      const drug = trigger && g.medicines.find((w) => hasWord(name, w));
      if (drug && !seen.has(g.id)) {
        seen.add(g.id);
        out.push({ medicine: name, group: g.name, reason: `Allergy noted: "${trigger}". ${name} belongs to ${g.name.toLowerCase()}.` });
      }
    }
    // The medicine itself named in the allergies, even if no group covers it.
    const first = words(name).split(' ')[0];
    if (!seen.size && first.length >= 5 && hasWord(allergy, first)) {
      out.push({ medicine: name, group: 'Named in the allergies', reason: `"${first}" is written in the patient's allergies.` });
    }
  }
  return out;
}

// ------------------------------------------------------------ ADR report

const ADR_TYPE = 'Suspected adverse drug reaction';
const ADR_OUTCOMES = ['Recovered', 'Recovering', 'Not yet recovered', 'Recovered with lasting effects', 'Died', 'Unknown'];
const ADR_SERIOUS = ['Hospital admission or longer stay', 'Life-threatening', 'Lasting disability', 'Birth defect', 'Death', 'Other medically important'];
const ADR_ACTIONS = ['Medicine stopped', 'Dose reduced', 'No change', 'Not known'];
// NEEDS_CLINICAL_REVIEW: these follow the usual WHO / national "blue form" headings. Check them against
// the current national pharmacovigilance form before sending reports.
const ADR_TEXT_FIELDS = {
  reaction: 'Description of the reaction', onset_date: 'Date the reaction started', stop_date: 'Date the reaction stopped',
  suspect_medicine: 'Suspected medicine (generic name)', suspect_brand: 'Brand name', batch_no: 'Batch number', manufacturer: 'Manufacturer',
  dose: 'Dose and how often', route: 'Route (e.g. by mouth)', start_date: 'Date the medicine was started', end_date: 'Date the medicine was stopped',
  indication: 'What the medicine was for', other_medicines: 'Other medicines taken in the last 3 months', relevant_history: 'Relevant history (e.g. pregnancy, liver disease)',
  rechallenge: 'Did the reaction come back when the medicine was taken again?',
};

/** Clean the ADR part of a record. Throws a plain message if something essential is missing. */
function cleanAdr(raw, str) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const k of Object.keys(ADR_TEXT_FIELDS)) out[k] = str(a[k], 2000);
  if (!out.reaction) throw new Error('Describe the reaction.');
  if (!out.suspect_medicine) throw new Error('Name the suspected medicine.');
  for (const k of ['onset_date', 'stop_date', 'start_date', 'end_date']) {
    if (out[k] && !/^\d{4}-\d{2}-\d{2}$/.test(out[k])) throw new Error(`${ADR_TEXT_FIELDS[k]}: use a date.`);
  }
  out.outcome = ADR_OUTCOMES.includes(a.outcome) ? a.outcome : 'Unknown';
  out.action = ADR_ACTIONS.includes(a.action) ? a.action : 'Not known';
  out.serious = (Array.isArray(a.serious) ? a.serious : []).filter((x) => ADR_SERIOUS.includes(x));
  return out;
}

module.exports = {
  ALLERGY_GROUPS, ALLERGY_LIST: LIST, allergyAlerts,
  ADR_TYPE, ADR_OUTCOMES, ADR_SERIOUS, ADR_ACTIONS, ADR_TEXT_FIELDS, cleanAdr,
};
