'use strict';
// Patient SMS confirmations: phone numbers, message text and sending.
// Pure functions only, so they can be tested without a database or a network.
const crypto = require('node:crypto');

const MAX_ATTEMPTS = 5;

/**
 * Turn a phone number as typed ("024 000 0101", "+233 24 000 0101", "00233...") into
 * international digits ("233240000101"). Returns null if it does not look like a phone number.
 */
function normalisePhone(raw, countryCode) {
  const cc = String(countryCode || '').replace(/\D/g, '');
  let s = String(raw || '').trim();
  if (!s) return null;
  const plus = s.startsWith('+');
  s = s.replace(/[\s\-().]/g, '');
  if (plus) s = s.slice(1);
  if (!/^\d+$/.test(s)) return null;
  if (!plus) {
    if (s.startsWith('00')) s = s.slice(2);
    else if (s.startsWith('0')) {
      if (!cc) return null;
      s = cc + s.slice(1);
    } else if (!cc || !s.startsWith(cc)) return null; // no leading 0 and no country code: ambiguous
  }
  return s.length >= 9 && s.length <= 15 ? s : null;
}

/** The confirmation text. It deliberately never names the illness or the medicines. */
function confirmationText({ pharmacyName, pharmacyPhone, ref, at, timeZone }) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
      .formatToParts(new Date(at))
      .map((p) => [p.type, p.value])
  );
  let text = `${pharmacyName}: thank you for visiting on ${parts.day} ${parts.month} at ${parts.hour}:${parts.minute}. Your record ref is ${ref}.`;
  if (pharmacyPhone) text += ` Questions? Call ${pharmacyPhone}.`;
  return text;
}

/**
 * SMS companies. Each has send({ to, text }) -> { ref, status }, and throws on failure.
 * To add a real company, add an entry here that calls its API with a key from the settings.
 */
const PROVIDERS = {
  test: {
    label: 'Test mode: no messages leave the pharmacy',
    async send() {
      return { ref: 'TEST-' + crypto.randomBytes(4).toString('hex').toUpperCase(), status: 'test' };
    },
  },
};

/** Try to send one queued message. Never throws: a failure comes back as status 'failed'. */
async function attemptSend(msg, provider) {
  if (!provider) return { status: 'failed', provider_ref: '', error: `No SMS company called "${msg.provider}" is set up.` };
  try {
    const r = await provider.send({ to: msg.to_phone, text: msg.body });
    return { status: r && r.status === 'test' ? 'test' : 'sent', provider_ref: String((r && r.ref) || ''), error: '' };
  } catch (e) {
    return { status: 'failed', provider_ref: '', error: String((e && e.message) || e).slice(0, 300) };
  }
}

module.exports = { MAX_ATTEMPTS, normalisePhone, confirmationText, PROVIDERS, attemptSend };
