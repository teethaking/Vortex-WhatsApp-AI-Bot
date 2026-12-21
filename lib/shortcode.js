'use strict';
/**
 * Short SESSION codes:  VTX-XXXX-XXXX-XXXX-XXXX-XXXX
 *
 * The full VORTEX2 SESSION_ID is ~20k chars and gets truncated when pasted
 * through WhatsApp/chat. A short code fixes that: the pair site encrypts
 * the session and stores ONLY the ciphertext (24h TTL, one-time claim);
 * the code itself carries the decryption key, so the server never holds
 * a usable login.
 *
 *   VTX-<id:8>-<key:16>   (Crockford base32, grouped in 4s)
 *   - id  = 40-bit random lookup key (sent to /api/claim)
 *   - key = 80-bit random secret (never sent to the server; the bot
 *           decrypts locally after fetching the ciphertext)
 *
 * Encryption: scrypt(key, salt) -> AES-256-GCM. Wrong key = auth failure.
 * Identical copy lives in the bot repo (lib/shortcode.js) — keep in sync.
 */
const crypto = require('crypto');

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32
const ID_LEN = 8;
const KEY_LEN = 16;

function randomCode(len) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[bytes[i] & 31];
  return out;
}

function group(s) {
  return s.match(/.{1,4}/g).join('-');
}

/** Generate a fresh short code: { code, id, key } */
function generateShortCode() {
  const id = randomCode(ID_LEN);
  const key = randomCode(KEY_LEN);
  return { code: `VTX-${group(id + key)}`, id, key };
}

/** Parse/normalise a short code, or null if it isn't one. Tolerant of
 *  case, spaces, missing dashes and common lookalikes (O->0, I/L->1). */
function parseShortCode(input) {
  if (typeof input !== 'string') return null;
  let s = input.trim().toUpperCase().replace(/[\s-]/g, '');
  if (!s.startsWith('VTX')) return null;
  s = s.slice(3).replace(/O/g, '0').replace(/[IL]/g, '1');
  if (s.length !== ID_LEN + KEY_LEN) return null;
  for (const c of s) if (!ALPHABET.includes(c)) return null;
  return { code: `VTX-${group(s)}`, id: s.slice(0, ID_LEN), key: s.slice(ID_LEN) };
}

function isShortCode(input) {
  return parseShortCode(input) !== null;
}

function deriveKey(key, salt) {
  return crypto.scryptSync(`vortex-short:${key}`, salt, 32, { N: 16384, r: 8, p: 1 });
}

/** Encrypt a SESSION_ID string. Returns a JSON-serialisable payload. */
function encryptSession(sessionId, key) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(key, salt), iv);
  const ct = Buffer.concat([cipher.update(String(sessionId), 'utf8'), cipher.final()]);
  return {
    v: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ct: ct.toString('base64'),
  };
}

/** Decrypt a payload from encryptSession. Throws on wrong key/tampering. */
function decryptSession(payload, key) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    deriveKey(key, Buffer.from(payload.salt, 'base64')),
    Buffer.from(payload.iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(payload.ct, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

/**
 * Bot side: claim a short code and return the full SESSION_ID.
 * Only the id is sent to the server; decryption happens locally.
 * The claim is one-time — call this only when actually restoring.
 */
async function claimShortCode(code, opts = {}) {
  const parsed = parseShortCode(code);
  if (!parsed) throw new Error('not a short session code');
  const base = (opts.baseUrl || process.env.SESSION_CLAIM_URL || 'https://vortex-pair-sigma.vercel.app').replace(/\/$/, '');
  const doFetch = opts.fetchImpl || fetch;
  const res = await doFetch(`${base}/api/claim`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: parsed.id }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.payload) {
    throw new Error(json.error || `claim failed (${res.status})`);
  }
  return decryptSession(json.payload, parsed.key);
}

module.exports = { generateShortCode, parseShortCode, isShortCode, encryptSession, decryptSession, claimShortCode };
