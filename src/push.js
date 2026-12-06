'use strict';
/**
 * Web Push, implemented with Node's built-in crypto only (no `web-push`
 * npm package — this environment can't npm-install, and Render's build
 * would pull in a dependency we can't test against here first).
 *
 * - VAPID (RFC 8292): a stable, persisted EC P-256 keypair identifies this
 *   server to push services. The public key (raw, uncompressed point) is
 *   what the browser passes to `PushManager.subscribe()`; a short-lived
 *   JWT signed with the private key goes in the Authorization header of
 *   every push sent.
 * - Message encryption (RFC 8291 aes128gcm, built on RFC 8188): each push
 *   payload is encrypted with a fresh ephemeral ECDH keypair against the
 *   subscription's public key + auth secret.
 */
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const VAPID_PATH = path.join(DATA_DIR, 'vapid.json');
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || 'mailto:admin@example.com';

function b64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBuf(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64');
}

function loadOrCreateVapidKeys() {
  if (fs.existsSync(VAPID_PATH)) {
    return JSON.parse(fs.readFileSync(VAPID_PATH, 'utf8'));
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const rawPublic = Buffer.concat([Buffer.from([0x04]), b64urlToBuf(jwk.x), b64urlToBuf(jwk.y)]);
  const record = {
    publicKeyRaw: b64url(rawPublic),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' })
  };
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(VAPID_PATH, JSON.stringify(record));
  return record;
}
const vapid = loadOrCreateVapidKeys();
const vapidPrivateKey = crypto.createPrivateKey(vapid.privateKeyPem);

function getVapidPublicKey() {
  return vapid.publicKeyRaw;
}

function makeVapidJwt(endpoint) {
  const origin = new URL(endpoint).origin;
  const header = { alg: 'ES256', typ: 'JWT' };
  const payload = { aud: origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: VAPID_SUBJECT };
  const signingInput = b64url(Buffer.from(JSON.stringify(header))) + '.' + b64url(Buffer.from(JSON.stringify(payload)));
  const signature = crypto.sign('sha256', Buffer.from(signingInput), { key: vapidPrivateKey, dsaEncoding: 'ieee-p1363' });
  return signingInput + '.' + b64url(signature);
}

/** RFC 8291 §4 message encryption into the RFC 8188 aes128gcm body. */
function encryptPayload(plaintext, subscription) {
  const uaPublic = b64urlToBuf(subscription.p256dh); // 65-byte uncompressed EC point
  const authSecret = b64urlToBuf(subscription.auth); // 16 bytes

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // 65-byte uncompressed EC point (ephemeral, per-message)
  const ecdhSecret = ecdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', ecdhSecret, authSecret, keyInfo, 32));

  const salt = crypto.randomBytes(16);
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));

  const padded = Buffer.concat([Buffer.from(plaintext, 'utf8'), Buffer.from([0x02])]); // 0x02 = last (only) record
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()]);
  const tag = cipher.getAuthTag();
  const record = Buffer.concat([encrypted, tag]);

  const rsBuf = Buffer.alloc(4);
  rsBuf.writeUInt32BE(padded.length, 0);
  const header = Buffer.concat([salt, rsBuf, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, record]);
}

function sendNotification(subscription, payloadObj) {
  return new Promise((resolve) => {
    let body;
    try {
      body = encryptPayload(JSON.stringify(payloadObj), subscription);
    } catch (e) {
      return resolve({ ok: false, error: 'encrypt failed: ' + e.message });
    }
    const jwt = makeVapidJwt(subscription.endpoint);
    const u = new URL(subscription.endpoint);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'POST',
        protocol: u.protocol,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Encoding': 'aes128gcm',
          'Content-Length': body.length,
          TTL: '60',
          Authorization: `vapid t=${jwt}, k=${vapid.publicKeyRaw}`
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data }));
      }
    );
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.write(body);
    req.end();
  });
}

module.exports = { getVapidPublicKey, sendNotification };
