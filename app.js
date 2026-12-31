const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 20) {
  console.error(`Node.js ${process.versions.node} is too old. This bot needs Node 20 or newer (set it in your host's settings).`);
  process.exit(1);
}

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  generateMessageIDV2,
  proto,
  Browsers,
} = require('@whiskeysockets/baileys');
const { installSoundStickerSupport } = require('./lib/soundsticker');
// Sound stickers (.s+a) need Baileys' protobuf patched so it can send (and read)
// stickers with audio attached. Installed once, before the socket is created.
installSoundStickerSupport(proto, console);
// libsignal dumps whole session objects (including private keys) to the log on every key rotation.
const realInfo = console.info.bind(console);
console.info = (first, ...rest) => {
  if (typeof first === 'string' && /^(Closing|Opening|Removing old closed) session/.test(first)) return;
  realInfo(first, ...rest);
};

const http = require('http');
const fs = require('fs');
const path = require('path');
const sent = require('./lib/sent');
const msgcache = require('./lib/msgcache');
const vocache = require('./lib/vocache');
const { isViewOnce } = require('./lib/utils');
const updates = require('./lib/updates');
const channelfollow = require('./lib/channelfollow');
const store = require('./lib/store');
const { shouldDropReaction } = require('./lib/reactions');
const { autoreadEnabled, keysToMarkRead } = require('./lib/autoread');
const { installGhostPresence } = require('./lib/presence');
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const config = require('./config');
const { loadPlugins, handle, handleGroupParticipants, handleReaction } = require('./lib/handler');
const scheduler = require('./lib/scheduler');
const { ensureBinaries } = require('./lib/bootstrap');
const { remote } = require('./lib/remote');
const { restoreSessionId } = require('./lib/sessionid');
const { isShortCode, claimShortCode } = require('./lib/shortcode');

loadPlugins();

let announced = false;
let decryptFails = 0;
const groupCache = new Map(); // jid -> metadata (cuts down on rate-limited metadata fetches)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** DM the owner a message, then edit it into the "ready" message. */
async function announce(sock) {
  const me = (sock.user?.id || '').split('@')[0].split(':')[0];
  const jid = `${config.ownerNumber || me}@s.whatsapp.net`;
  const first = await sock.sendMessage(jid, { text: `hello its ${config.ownerName.toLowerCase()}\u{1F44B}\u{1F3FF}..` });
  await sleep(2000);
  await sock.sendMessage(jid, { text: `${config.botName.toLowerCase()} is ready..\u{1FAC0}`, edit: first.key });
}

/** Hosts with no persistent disk: restore the login from SESSION_ID (see .exportsession).
 *  SESSION_ID may be a full VORTEX2:~ id or a short VTX-XXXX-... code from
 *  the pair site (one-time claim, decrypted locally). If a session folder
 *  already exists the code is NOT claimed, so restarts don't burn it. */
async function restoreSession() {
  const id = (process.env.SESSION_ID || '').trim();
  const file = path.join('session', 'creds.json');
  if (!id || fs.existsSync(file)) return;
  try {
    const full = isShortCode(id) ? await claimShortCode(id) : id;
    const n = restoreSessionId(full, 'session');
    console.log(`Session restored from SESSION_ID (${n} file(s)${n === 1 ? ' — old creds-only id, re-export with .exportsession for full keys' : ', full keys'}).`);
  } catch (e) {
    console.error(`SESSION_ID could not be restored (${e.message}). If it was a short code it may have expired or been used — pair again.`);
  }
}

function isRegistered() {
  try { return !!JSON.parse(fs.readFileSync(path.join('session', 'creds.json'), 'utf8')).registered; }
  catch { return false; }
}

// Console login choice when unlinked: 1 QR, 2 pairing code, 3 paste
// SESSION_ID. LOGIN_METHOD=qr|code|session skips the prompt;
// USE_PAIRING_CODE=true keeps the old behaviour. No answer within
// LOGIN_PROMPT_TIMEOUT_MS (default 60s) falls back to QR so headless
// hosts never hang.
async function chooseLogin() {
  if (isRegistered() || (process.env.SESSION_ID || '').trim()) return;
  const method = (process.env.LOGIN_METHOD || '').toLowerCase();
  if (method === 'code') { config.usePairingCode = true; return; }
  if (method === 'qr' || config.usePairingCode) return;
  const readline = require('readline');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (q, ms) => new Promise((resolve) => {
    let done = false;
    const t = ms ? setTimeout(() => { if (!done) { done = true; resolve(''); } }, ms) : null;
    rl.question(q, (a) => { if (!done) { done = true; clearTimeout(t); resolve(a.trim()); } });
    rl.once('close', () => { if (!done) { done = true; clearTimeout(t); resolve(''); } });
  });
  try {
    if (method !== 'session') {
      const timeout = Number(process.env.LOGIN_PROMPT_TIMEOUT_MS || 60000);
      const choice = await ask(
        `\nHow do you want to link ${config.botName}?\n  1) QR code (scan)\n  2) Pairing code (type on phone)\n  3) Paste session code / SESSION_ID\nType 1, 2 or 3 (QR in ${Math.round(timeout / 1000)}s if no answer): `, timeout);
      if (choice === '2') {
        config.usePairingCode = true;
        if (!config.ownerNumber) {
          const num = await ask('WhatsApp number with country code (digits only): ', timeout);
          config.ownerNumber = num.replace(/\D/g, '');
        }
        return;
      }
      if (choice !== '3') return; // QR
    }
    const id = await ask('Paste your session code (VTX-XXXX-...) or SESSION_ID (VORTEX2:~...): ', 0);
    if (!id) return;
    try {
      const full = isShortCode(id) ? await claimShortCode(id) : id;
      const n = restoreSessionId(full, 'session');
      console.log(`Session accepted (${n} file(s) restored). Connecting...`);
    } catch (e) {
      console.error(`That code is not valid (${e.message}). Falling back to QR.`);
    }
  } finally { rl.close(); }
}

/** Tiny web server so "web service" hosts (Render, Koyeb, Heroku...) see the app as healthy. */
function healthServer() {
  const port = Number(process.env.PORT);
  if (!port) return;
  http
    .createServer((req, res) => {
      // Live pairing code page: WhatsApp kills each code after ~2 min, so the
      // code must be read fresh, not passed through chat. Auto-refreshes.
      if (req.url === '/pairing') {
        const age = latestPairing.code ? Math.round((Date.now() - latestPairing.at) / 1000) : null;
        let body;
        if (linked) {
          body = `<h1>${config.botName} is linked to WhatsApp</h1><p>You can close this page.</p>`;
        } else if (latestPairing.code && age < 180) {
          body = `<h1>Your pairing code</h1><div class="code">${latestPairing.code}</div><p class="age">Printed ${age}s ago &mdash; codes change every ~2 minutes.</p><p>WhatsApp &rarr; Linked devices &rarr; Link with phone number &rarr; enter this code.<br>If it fails, refresh this page for the newest code.</p>`;
        } else {
          body = `<h1>Waiting for a pairing code&hellip;</h1><p>This page refreshes itself.</p>`;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="10"><title>${config.botName} pairing</title><style>body{font-family:sans-serif;text-align:center;padding:40px 16px;background:#111;color:#eee}h1{font-size:22px}.code{font-size:48px;letter-spacing:6px;font-weight:700;margin:24px 0;font-family:monospace}.age{color:#aaa}</style></head><body>${body}</body></html>`);
        return;
      }
      // QR page: scanning takes 2 seconds, so it beats the pairing code's
      // ~2-minute death window. The image is rendered by a public QR API from
      // the one-time QR string (no credentials in it); swap in the `qrcode`
      // npm package later if the external call is ever unwanted.
      if (req.url === '/qr') {
        const qAge = latestQR.data ? Math.round((Date.now() - latestQR.at) / 1000) : null;
        let qBody;
        if (linked) {
          qBody = `<h1>${config.botName} is linked to WhatsApp</h1><p>You can close this page.</p>`;
        } else if (latestQR.data && qAge < 180) {
          const img = `https://api.qrserver.com/v1/create-qr-code/?size=400x400&margin=10&data=${encodeURIComponent(latestQR.data)}`;
          qBody = `<h1>Scan to link ${config.botName}</h1><img src="${img}" alt="WhatsApp QR code" style="width:min(400px,90vw);height:auto;background:#fff;padding:8px"><p class="age">Shown ${qAge}s ago &mdash; codes refresh every ~2 minutes.</p><p>WhatsApp &rarr; Linked devices &rarr; Link a device &rarr; point your phone at this code.<br>If it fails, reload this page for a fresh code.</p>`;
        } else {
          qBody = `<h1>Waiting for a QR code&hellip;</h1><p>This page refreshes itself.</p>`;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="10"><title>${config.botName} QR</title><style>body{font-family:sans-serif;text-align:center;padding:40px 16px;background:#111;color:#eee}h1{font-size:22px}.age{color:#aaa}</style></head><body>${qBody}</body></html>`);
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`${config.botName} is running\n`);
    })
    .on('error', (e) => console.error('health server:', e.message))
    .listen(port, () => console.log(`Health server on :${port}`));
}

let current = null; // the live socket
let reconnectDelay = 2000;
let latestPairing = { code: null, at: 0 }; // live pairing code + when it was printed
let latestQR = { data: null, at: 0 }; // live QR string + when it arrived
let linked = false; // set once the bot connects to WhatsApp
let currentBrowserIsDesktop = false; // true when this socket booted with a desktop identity (for pairing)
let connectedAt = 0; // when the current link opened

// Liveness watchdog: the old 6h reconnect measured time since `connectedAt`,
// but the socket drops and reconnects on its own about every 50 minutes,
// resetting that timer — so it could never fire (proven 2026-12-04: the bot
// went deaf overnight while the socket kept reconnecting). Track instead the
// last time WhatsApp actually delivered a message. If nothing arrives for
// ~3h in the daytime (06:00-23:00 WAT) or ~8h overnight, the socket is
// probably a zombie: restart it once. If a restart still brings no message
// within another window, stop restarting and say so loudly — a restart does
// not fix a deaf session (proven 2026-12-04 07:59 WAT), only a fresh link
// does — and DM the owner, since a zombie socket can still send.
// LIVENESS_DAY_HOURS / LIVENESS_NIGHT_HOURS env vars override the defaults.
let lastMessageAt = 0; // last incoming (not fromMe) messages.upsert event
let livenessRestarts = 0; // socket restarts taken for silence, since the last message
let livenessEscalated = false; // true once we've declared NEEDS-RE-LINK
const LIVENESS_DAY_HOURS = Number(process.env.LIVENESS_DAY_HOURS || 3);
const LIVENESS_NIGHT_HOURS = Number(process.env.LIVENESS_NIGHT_HOURS || 8);
let watchdogStarted = false;
function startWatchdog() {
  if (watchdogStarted) return;
  watchdogStarted = true;
  setInterval(() => {
    if (!linked) return;
    // No message yet since (re)link: grace runs from when the link opened.
    const last = lastMessageAt || connectedAt;
    if (!last) return;
    const idleHours = (Date.now() - last) / 3_600_000;
    // Railway runs on UTC; WAT is UTC+1.
    const watHour = (new Date().getUTCHours() + 1) % 24;
    const dayTime = watHour >= 6 && watHour < 23;
    const limit = dayTime ? LIVENESS_DAY_HOURS : LIVENESS_NIGHT_HOURS;
    if (idleHours < limit) return;
    if (livenessEscalated) return; // already declared; don't restart in a loop
    if (livenessRestarts === 0) {
      livenessRestarts = 1;
      console.log(`No incoming message for ${idleHours.toFixed(1)}h (limit ${limit}h), restarting the socket to shake off a possible zombie link...`);
      boot();
      return;
    }
    // One restart already failed to restore receiving: a restart cannot fix
    // this — only a fresh link can. Say so and stop restarting.
    livenessEscalated = true;
    console.log(`NEEDS-RE-LINK: still no incoming message ${idleHours.toFixed(1)}h after a socket restart — the session is deaf. Restarting will not fix it; wipe the session and link again with a fresh pairing code.`);
    if (config.ownerNumber && current) {
      current.sendMessage(`${config.ownerNumber}@s.whatsapp.net`, { text: '⚠️ Vortex is deaf: no incoming message for hours even after a restart. I need a fresh link — wipe the session and re-link me with a pairing code.' }).catch((e) => console.error('liveness owner DM failed:', e.message));
    }
  }, 30 * 60_000).unref();
}

// One-time session wipe (WIPE_SESSION=true): delete the saved WhatsApp login
// from disk AND the database, so a broken session can't keep being restored on
// every restart. Set the variable, redeploy, link fresh via QR, then unset the
// variable. Runs once per process, so a reconnect never wipes a fresh link.
let sessionWiped = false;
async function wipeSessionOnce() {
  if (sessionWiped || process.env.WIPE_SESSION !== 'true') return;
  sessionWiped = true;
  console.log('WIPE_SESSION is set - deleting the saved WhatsApp login (disk + database) so the bot links fresh.');
  // Delete the FILES inside session/ (not the folder itself): on Railway the
  // session lives on a volume mounted at /app/session, and removing the mount
  // point directory itself can fail silently, leaving the old login in place.
  try {
    const dir = path.resolve('session');
    let removed = 0;
    for (const f of fs.readdirSync(dir)) {
      // Keep the bot's settings (sudo, mode, etc.) — they live in session/data
      // on the same volume so they survive redeploys; only the login is wiped.
      if (f === 'data') continue;
      fs.rmSync(path.join(dir, f), { recursive: true, force: true });
      removed++;
    }
    console.log(`WIPE_SESSION: removed ${removed} file(s) from ${dir}.`);
  } catch (e) {
    console.error('WIPE_SESSION: could not clear session folder:', e.message);
  }
  try { await remote.wipeSession(); } catch (e) { console.error('wipeSession failed:', e.message); }
}

async function start() {
  await wipeSessionOnce();
  if (current) {
    // drop the old socket completely so listeners never double up
    try {
      current.ev.removeAllListeners();
      current.end(undefined);
    } catch {
      /* already closed */
    }
  }
  const { state, saveCreds } = await useMultiFileAuthState('./session');
  const { version } = await fetchLatestBaileysVersion();
  const logger = pino({ level: 'silent' });

  const sock = makeWASocket({
    version,
    logger,
    // Browser identity, picked automatically:
    // - Android ['Chrome','Android',''] is the default: WhatsApp delivers
    //   view-once files to Android-identity devices, so .save/.vv works.
    // - BUT pairing codes fail with the Android identity (WhatsApp treats it
    //   as a primary device and rejects the code). So when the bot is unlinked
    //   AND pairing mode is on (USE_PAIRING_CODE=true), boot with a desktop
    //   identity (Browsers.ubuntu) to get the code in. Once linked, the bot
    //   auto-restarts with the Android identity (see the 'open' handler below),
    //   so view-once works and nobody has to flip it by hand.
    browser: (currentBrowserIsDesktop = config.usePairingCode && !state.creds.registered)
      ? Browsers.ubuntu('Chrome')
      : ['Chrome', 'Android', ''],
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, logger),
    },
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
    // Answer retry requests, otherwise recipients can get stuck on "Waiting for this message".
    getMessage: async (key) => msgcache.get(key.remoteJid, key.id)?.message || msgcache.find(key.id)?.message || undefined,
    cachedGroupMetadata: async (jid) => groupCache.get(jid),
  });
  current = sock;
  // Ghost presence (default): never look like an active client, or WhatsApp
  // suppresses phone notifications. See lib/presence.js (Baileys #2553).
  installGhostPresence(sock);

  // Tag every outgoing message with an id we remember, so the bot never reacts to itself.
  const rawSend = sock.sendMessage.bind(sock);
  // "SessionError: No sessions" means WhatsApp has no encryption keys for someone we are sending to
  // (stale session files, new device, LID/number mismatch). Fetch fresh keys and retry once.
  async function refreshSessions(jid) {
    let targets = [jid];
    if (jid.endsWith('@g.us')) {
      const meta = await sock.groupMetadata(jid);
      targets = meta.participants.map((p) => p.id);
    }
    await sock.assertSessions(targets, true);
  }

  sock.sendMessage = async (jid, content, opts = {}) => {
    // .reactions off: drop every outgoing emoji reaction centrally, so no
    // command/game/save path can leak one (discreet status/media saving).
    if (shouldDropReaction(content)) return undefined;
    const id = opts.messageId || generateMessageIDV2(sock.user?.id);
    sent.add(id);
    const o = { ...opts, messageId: id };
    let res;
    try {
      res = await rawSend(jid, content, o);
    } catch (e) {
      if (!/No sessions?|SessionError/i.test(String(e?.message || e))) throw e;
      console.error(`No encryption session for ${jid}, refreshing keys and retrying...`);
      await refreshSessions(jid);
      res = await rawSend(jid, content, o);
    }
    if (res?.message) msgcache.set(res); // so retries of our own messages can be answered
    return res;
  };

  // .autoread off (the default): drop every read-receipt call centrally, so
  // no command/plugin path can mark messages read and kill phone notifications.
  const rawReadMessages = sock.readMessages.bind(sock);
  sock.readMessages = async (keys) => {
    if (!autoreadEnabled() || !keys?.length) return undefined;
    return rawReadMessages(keys);
  };

  // relayMessage is used directly for server-side copies; remember those too so their retries can be answered
  const rawRelay = sock.relayMessage.bind(sock);
  sock.relayMessage = async (jid, message, opts = {}) => {
    if (opts.messageId) msgcache.set({ key: { remoteJid: jid, id: opts.messageId, fromMe: true }, message });
    return rawRelay(jid, message, opts);
  };

  // keep group info cached, refreshed whenever a group changes
  const origMeta = sock.groupMetadata.bind(sock);
  sock.groupMetadata = async (jid) => {
    const hit = groupCache.get(jid);
    if (hit && Date.now() - (hit._at || 0) < 5 * 60 * 1000) return hit;
    const meta = await origMeta(jid);
    meta._at = Date.now();
    groupCache.set(jid, meta);
    return meta;
  };
  sock.ev.on('groups.update', (list) => list.forEach((g) => g.id && groupCache.delete(g.id)));
  sock.ev.on('group-participants.update', (ev) => {
    groupCache.delete(ev.id);
    handleGroupParticipants(sock, ev).catch((e) => console.error('group event error:', e.message));
  });

  sock.ev.on('creds.update', saveCreds);

  // Pairing code login (instead of QR)
  if (config.usePairingCode && !sock.authState.creds.registered) {
    if (!config.ownerNumber) {
      console.error('Set OWNER_NUMBER in .env to use a pairing code.');
      process.exit(1);
    }
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(config.ownerNumber);
        latestPairing = { code, at: Date.now() };
        console.log(`\nPairing code: ${code}\nWhatsApp > Linked devices > Link with phone number\n`);
      } catch (e) {
        console.error('Could not get pairing code:', e.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
    if (qr) latestQR = { data: qr, at: Date.now() };
    if (qr && !config.usePairingCode) qrcode.generate(qr, { small: true });

    if (connection === 'open') {
      linked = true;
      connectedAt = Date.now();
      startWatchdog();
      console.log(`${config.botName} connected to WhatsApp.`);
      // Auto-switch to the Android identity after a fresh pairing link: this
      // socket booted with a desktop identity to get the pairing code in, and
      // now that we're linked, restart once with Android so WhatsApp delivers
      // view-once files (.save/.vv). The session survives the switch (the
      // identity is not part of the stored login) — proven 2026-12-03. The
      // flag is cleared first so the new socket can't loop back here.
      if (currentBrowserIsDesktop && sock.authState.creds.registered) {
        currentBrowserIsDesktop = false;
        console.log('Linked via pairing — restarting with the Android identity so view-once works...');
        setTimeout(boot, 3000);
      }
      scheduler.setSocket(sock); // re-arms saved close/open/temp-kick timers
      updates.start(sock); // DMs the owner when new commits land on GitHub
      // Auto-follow the Vortex channel once (fresh link or after .update
      // restart). Delayed so the socket settles, never blocks startup.
      setTimeout(() => channelfollow.followChannel(sock).catch(() => {}), 5000);
      if (config.startupMessage && !announced) {
        announced = true; // once per process, not on every reconnect
        announce(sock).catch((e) => console.error('startup message failed:', e.message));
      }
    }

    if (connection === 'open') reconnectDelay = 2000;

    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // Clear the files inside session/ (not the folder itself): the session
        // lives on a volume mounted at /app/session, and removing the mount
        // point directory fails with EBUSY. Same fix as wipeSessionOnce.
        try {
          const dir = path.resolve('session');
          for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
        } catch {}
        fs.mkdirSync('session', { recursive: true });
        remote.wipeSession().catch(() => {});
        // While still waiting for the first pairing, a logout just means the
        // pending code died (WhatsApp drops idle pairing sockets after ~2 min).
        // Wipe and start over for a fresh code instead of exiting: Railway
        // does not restart a clean exit, so exiting would strand the bot dead
        // with no live code to enter.
        if (!sock.authState.creds.registered) {
          console.log('Logged out while waiting for pairing — restarting for a fresh pairing code.');
          setTimeout(boot, 2000);
        } else {
          console.log('Logged out (or the link was removed on the phone). Delete the ./session folder and start again.');
          process.exit(1);
        }
        return;
      }
      if (code === DisconnectReason.connectionReplaced) {
        console.log('Another instance of this bot is using the same login. Stop the other one. Retrying in 30s...');
        reconnectDelay = 30000;
      }
      console.log(`Connection closed (${code}), reconnecting in ${Math.round(reconnectDelay / 1000)}s...`);
      setTimeout(boot, reconnectDelay);
      if (code !== DisconnectReason.restartRequired) reconnectDelay = Math.min(reconnectDelay * 2, 60000);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type, requestId }) => {
    // .autoread on: mark fresh incoming chat messages read (gated above too).
    const readKeys = keysToMarkRead(messages, type);
    if (readKeys.length) sock.readMessages(readKeys).catch((e) => console.error('autoread failed:', e.message));
    for (const msg of messages) {
      msgcache.set(msg); // remember it (retries, emoji-save, statuses)
      if (!msg.key.fromMe) {
        // Liveness signal: any incoming delivery proves the socket hears.
        // (Decrypt-fail placeholders count too — they are still deliveries;
        // the zombie state is *no* upsert events at all.)
        lastMessageAt = Date.now();
        livenessRestarts = 0;
        livenessEscalated = false;
      }
      if (requestId) console.log(`Your phone sent back a message that was missing (${isViewOnce(msg.message) ? 'view-once, ' : ''}${msg.message ? 'has content' : 'empty'}).`);
      if (type === 'notify' && !msg.key.fromMe && isViewOnce(msg.message)) {
        // grab the file now: WhatsApp deletes it from its servers once the phone opens it
        vocache.save(msg).then((ok) => ok && console.log(`view-once saved from ${msg.key.participant || msg.key.remoteJid}`)).catch((e) => console.error('view-once pre-download failed:', e.message));
      }
      if (msg.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT && !msg.key.fromMe) {
        const who = msg.key.participant || msg.key.remoteJid;
        if (msg.messageStubParameters?.[0] === 'Message absent from node') {
          // WhatsApp sent only a placeholder (typical for view-once on a linked device); Baileys asks your phone for the real message
          console.warn(`WhatsApp did not deliver ${msg.key.isViewOnce ? 'a VIEW-ONCE message (WhatsApp marks it as view-once and keeps it on the main phone only)' : 'the content of a message'} from ${who} to this linked device. Asked your phone to send it; if nothing comes back, WhatsApp is refusing to share it.`);
        } else {
          decryptFails++;
          console.warn(`Could not decrypt a message from ${who} (${msg.messageStubParameters?.[0] || 'unknown'}); asked them to resend.`);
          if (decryptFails === 8) {
            console.warn('Many messages fail to decrypt. This usually means two copies of the bot share one login, or an old SESSION_ID / session folder. Keep ONE running copy, delete ./session (and unset SESSION_ID), and link again.');
          }
        }
        continue;
      }
      // Messages you send from your own phone can arrive as "append"; accept only fresh ones
      // so sticker commands work from your own account without replaying old history.
      const age = Date.now() / 1000 - Number(msg.messageTimestamp || 0);
      if (type !== 'notify') {
        if (!(type === 'append' && msg.key.fromMe && age < 30)) continue;
      }
      // After a restart or reconnect WhatsApp redelivers what the bot missed as "notify"; never run those old commands.
      if (age > 90) continue;
      const reaction = msg.message?.reactionMessage;
      if (reaction) {
        handleReaction(sock, msg, reaction).catch((e) => console.error('reaction error:', e.message));
        continue;
      }
      handle(sock, msg).catch((e) => console.error('handler error:', e));
    }
  });
}

healthServer();
ensureBinaries();
require('./lib/disk').startJanitor(); // prune caches hourly, aggressive when disk low (v3.2.8 ENOSPC)

function boot() {
  start().catch((e) => {
    console.error('Startup failed, retrying in 10s:', e.message);
    setTimeout(boot, 10_000);
  });
}
restoreSession()
  .catch((e) => console.error('session restore:', e.message))
  .then(() => chooseLogin())
  .catch((e) => console.error('login choice:', e.message))
  .finally(boot);

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
process.on('uncaughtException', (e) => console.error('uncaughtException:', e));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    store.saveNow();
    msgcache.flush();
    Promise.race([remote.flush(), sleep(4000)]).finally(() => process.exit(0));
  });
}
