'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// SESSION_ID v2 carries the WHOLE auth state (creds.json + every signal
// key file: pre-keys, sessions, sender keys...), gzipped. The old v1
// format carried creds.json only, so a restored bot had a login but no
// encryption keys — recipients got stuck on "Waiting for this message".
// v1 ids still restore (creds only) for backward compatibility.
function encodeSessionDir(dir = 'session') {
  const files = {};
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    files[name] = fs.readFileSync(full).toString('base64');
  }
  if (!files['creds.json']) throw new Error('no creds.json in session folder');
  const payload = JSON.stringify({ v: 2, files });
  return 'VORTEX2:~' + zlib.gzipSync(payload).toString('base64');
}

function decodeSessionId(id) {
  const raw = String(id || '').trim();
  const body = raw.replace(/^[\w-]+:~?/, '');
  const buf = Buffer.from(body, 'base64');
  if (/^VORTEX2:/i.test(raw)) {
    const parsed = JSON.parse(zlib.gunzipSync(buf).toString('utf8'));
    if (parsed.v !== 2 || !parsed.files || !parsed.files['creds.json']) throw new Error('bad v2 session');
    return parsed.files;
  }
  const json = buf.toString('utf8');
  JSON.parse(json);
  return { 'creds.json': Buffer.from(json, 'utf8').toString('base64') };
}

function restoreSessionId(id, dir = 'session') {
  const files = decodeSessionId(id);
  fs.mkdirSync(dir, { recursive: true });
  let count = 0;
  for (const [name, b64] of Object.entries(files)) {
    if (name !== path.basename(name) || !name.endsWith('.json')) continue;
    const content = Buffer.from(b64, 'base64');
    JSON.parse(content.toString('utf8'));
    fs.writeFileSync(path.join(dir, name), content);
    count++;
  }
  return count;
}

module.exports = { encodeSessionDir, decodeSessionId, restoreSessionId };
