'use strict';
// Money reports: who owes what and for how long (ageing), the monthly owner report, and the
// price list. Pure functions over plain rows, so the arithmetic is tested without a database.

const BUCKETS = [['0–30 days', 0, 30], ['31–60 days', 31, 60], ['61–90 days', 61, 90], ['Over 90 days', 91, Infinity]];
const OPEN = ['Not submitted', 'Submitted', 'Part paid', 'Rejected'];
const cents = (n) => Math.round((Number(n) || 0) * 100);
const amount = (c) => c / 100;
const dayNumber = (ymd) => Math.floor(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)) / 864e5);

/**
 * Money still owed on claims, by payer and by age (days since the service, in the pharmacy's dates).
 * rows: { service_day: 'YYYY-MM-DD', total, amount_paid, status, payer_name }
 */
function ageing(rows, today) {
  const byPayer = new Map();
  const blank = (name) => ({ name, buckets: BUCKETS.map(() => 0), owed: 0, count: 0, rejected: 0, not_submitted: 0 });
  const all = blank('All payers');
  for (const r of rows) {
    if (!OPEN.includes(r.status)) continue;
    const owed = cents(r.total) - cents(r.amount_paid);
    if (owed <= 0) continue;
    const days = Math.max(0, dayNumber(today) - dayNumber(r.service_day));
    const b = BUCKETS.findIndex(([, lo, hi]) => days >= lo && days <= hi);
    for (const p of [byPayer.get(r.payer_name) || byPayer.set(r.payer_name, blank(r.payer_name)).get(r.payer_name), all]) {
      p.buckets[b] += owed;
      p.owed += owed;
      p.count += 1;
      if (r.status === 'Rejected') p.rejected += 1;
      if (r.status === 'Not submitted') p.not_submitted += 1;
    }
  }
  const out = (p) => ({ ...p, buckets: p.buckets.map(amount), owed: amount(p.owed) });
  return {
    buckets: BUCKETS.map(([label]) => label),
    payers: [...byPayer.values()].sort((a, b) => b.owed - a.owed || a.name.localeCompare(b.name)).map(out),
    total: out(all),
  };
}

/**
 * One month's figures for the owner.
 * records: { total, payer, payer_name, pharmacist, type, referred, claim_status, amount_paid }
 * owedNow: the "All payers" total from ageing() today.
 */
function monthly(records, owedNow) {
  const sum = (list, f) => amount(list.reduce((t, r) => t + cents(f(r)), 0));
  const group = (key) => {
    const m = new Map();
    for (const r of records) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
    return [...m.entries()];
  };
  const claimed = records.filter((r) => r.payer === 'Insurance' || r.payer === 'Company scheme');
  return {
    visits: records.length,
    value: sum(records, (r) => r.total),
    cash: sum(records.filter((r) => r.payer === 'Cash'), (r) => r.total),
    referrals: records.filter((r) => r.referred).length,
    owed_now: owedNow,
    by_payer: group((r) => r.payer_name).filter(([, list]) => list.some((r) => claimed.includes(r)))
      .map(([name, list]) => ({
        name, visits: list.length, claimed: sum(list, (r) => r.total), paid: sum(list, (r) => r.amount_paid),
        owed: sum(list.filter((r) => r.claim_status !== 'Paid'), (r) => (Number(r.total) || 0) - (Number(r.amount_paid) || 0)),
        rejected: list.filter((r) => r.claim_status === 'Rejected').length,
      })).sort((a, b) => b.claimed - a.claimed),
    by_pharmacist: group((r) => r.pharmacist).map(([name, list]) => ({ name, visits: list.length, value: sum(list, (r) => r.total) }))
      .sort((a, b) => b.visits - a.visits),
    by_type: group((r) => r.type).map(([type, list]) => ({ type, visits: list.length })).sort((a, b) => b.visits - a.visits),
  };
}

/** Check a price list from Settings: { "<type>": amount }. Returns the cleaned list or throws. */
function cleanFees(raw, types) {
  const obj = typeof raw === 'string' ? (() => { try { return JSON.parse(raw || '{}'); } catch { throw new Error('The price list could not be read.'); } })() : raw;
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('The price list could not be read.');
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!types.includes(k)) throw new Error(`"${k}" is not a type of consultation.`);
    if (v === '' || v === null) continue;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > 1e6) throw new Error(`The fee for "${k}" must be a number of 0 or more.`);
    out[k] = Math.round(n * 100) / 100;
  }
  return out;
}

module.exports = { BUCKETS, ageing, monthly, cleanFees, dayNumber };
