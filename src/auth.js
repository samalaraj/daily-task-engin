'use strict';
const crypto = require('crypto');
const https = require('https');

/* ---------- password hashing (scrypt, built into node, no dependency) ---------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  // timing-safe compare
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(check, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* ---------- tokens ---------- */
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

/* ---------- email sending via Resend's plain HTTPS API ----------
 * No npm dependency — Resend's API is one POST request. If RESEND_API_KEY
 * isn't set yet, we log the email to the console instead of sending it, so
 * signup/verification still "work" end to end during setup — the operator
 * just has to go read the server log for the link until a key is added.
 */
function sendEmail({ to, subject, html }) {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.RESEND_FROM || 'PlanAhead <onboarding@resend.dev>';
  if (!apiKey) {
    console.log(`\n[email:NOT SENT — no RESEND_API_KEY set] to=${to} subject="${subject}"\n${html}\n`);
    return Promise.resolve({ sent: false, reason: 'no RESEND_API_KEY configured' });
  }
  const payload = JSON.stringify({ from, to: [to], subject, html });
  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: 'api.resend.com',
        path: '/emails',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${apiKey}`
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ sent: true });
          } else {
            console.error(`[email:FAILED] ${res.statusCode} ${data}`);
            resolve({ sent: false, reason: `Resend returned ${res.statusCode}` });
          }
        });
      }
    );
    req.on('error', (e) => {
      console.error('[email:FAILED]', e.message);
      resolve({ sent: false, reason: e.message });
    });
    req.write(payload);
    req.end();
  });
}

module.exports = { hashPassword, verifyPassword, randomToken, sendEmail };
