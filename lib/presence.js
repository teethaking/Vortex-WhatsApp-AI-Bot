const store = require('./store');

/**
 * Ghost presence (default): the bot must never look like an active client,
 * or WhatsApp suppresses push notifications on the owner's phone.
 *
 * Root cause found 2026-12-31 (Baileys 7, WhiskeySockets/Baileys#2553):
 * markOnlineOnConnect:false alone is NOT enough. Baileys announces the push
 * name on every creds.update with a typeless <presence/> node, and a typeless
 * presence means "available". creds.update fires on ordinary incoming-message
 * key churn, so every incoming message flipped the account online for
 * minutes and killed phone notifications — even with .autoread off.
 *
 * Defences, all active while ghost mode is on (.presence off, the default):
 * 1. Normalise creds.update payloads that carry no `me`, attaching the stored
 *    one, so Baileys sees no push-name change and sends no bare presence.
 *    Real push-name updates (payload carries `me`) pass through untouched.
 * 2. Gate sendPresenceUpdate: 'available' is dropped centrally; typing
 *    ('composing'/'recording') still shows during a command, then an
 *    'unavailable' reassert is scheduled right after.
 * 3. Reassert 'unavailable' on connect and every 60s, in case anything else
 *    (server, another path) flips presence back.
 *
 * .presence on = old behaviour: bot shows online, phone may not notify.
 */
function presenceOnline() {
  return store.db.presenceOnline === true;
}

/** Attach stored `me` to partial creds.update payloads (Baileys #2553 workaround). */
function normalizeCredsUpdate(data, storedMe) {
  if (data && typeof data === 'object' && !data.me && storedMe) {
    return { ...data, me: storedMe };
  }
  return data;
}

function installGhostPresence(sock) {
  // 1. creds.update normalisation, before Baileys' own listener sees it.
  const rawEmit = sock.ev.emit.bind(sock.ev);
  sock.ev.emit = (event, data) => {
    if (event === 'creds.update' && !presenceOnline()) {
      data = normalizeCredsUpdate(data, sock.authState?.creds?.me);
    }
    return rawEmit(event, data);
  };

  // 2. Central presence gate.
  const rawPresence = sock.sendPresenceUpdate.bind(sock);
  let reassertTimer = null;
  const reassertUnavailable = () => {
    if (presenceOnline()) return;
    rawPresence('unavailable').catch(() => {});
  };
  const scheduleReassert = (ms = 12_000) => {
    if (reassertTimer) clearTimeout(reassertTimer);
    reassertTimer = setTimeout(reassertUnavailable, ms);
    reassertTimer.unref?.();
  };
  sock.sendPresenceUpdate = async (type, jid) => {
    if (!presenceOnline()) {
      if (type === 'available') return undefined; // ghost: never look active
      const res = await rawPresence(type, jid);
      // Typing/recording implies activity; go back to unavailable after.
      if (type === 'composing' || type === 'recording') scheduleReassert();
      return res;
    }
    return rawPresence(type, jid);
  };

  // 3. Periodic reassert while connected (cleared when socket ends).
  const timer = setInterval(() => {
    if (sock.user) reassertUnavailable();
  }, 60_000);
  timer.unref?.();
  sock.ev.on('connection.update', ({ connection }) => {
    if (connection === 'open') reassertUnavailable();
    if (connection === 'close') clearInterval(timer);
  });

  return { reassertUnavailable, scheduleReassert };
}

module.exports = { presenceOnline, normalizeCredsUpdate, installGhostPresence };
