// Auto-follow the Vortex WhatsApp channel once per bot account.
// Runs on connection open (fresh link and after .update restart alike),
// never blocks startup, one attempt per process, success flag persisted in
// the store so reconnects don't spam. Failure retries on next boot.
// CHANNEL_FOLLOW_URL env overrides the channel; set it to off/false/empty
// in config to disable.
const config = require('../config');
const store = require('./store');

let attempted = false;

function inviteCode(url) {
  const m = String(url || '').match(/whatsapp\.com\/channel\/([A-Za-z0-9]+)/);
  return m ? m[1] : null;
}

async function followChannel(sock, log = console) {
  const url = config.channelFollowUrl;
  if (!url) return { skipped: 'disabled' };
  const code = inviteCode(url);
  if (!code) return { skipped: 'bad-url' };
  if (attempted) return { skipped: 'already-attempted' };
  attempted = true;

  store.db.channelFollowed = store.db.channelFollowed || {};
  if (store.db.channelFollowed[code]) return { skipped: 'already-followed' };
  if (typeof sock?.newsletterMetadata !== 'function' || typeof sock?.newsletterFollow !== 'function') {
    log.log('channel follow: newsletter api not available on this socket, skipping');
    return { skipped: 'no-api' };
  }

  try {
    const meta = await sock.newsletterMetadata('invite', code);
    const jid = meta?.id;
    if (!jid) throw new Error('channel not found for invite code');
    await sock.newsletterFollow(jid);
    store.db.channelFollowed[code] = { jid, at: Date.now() };
    store.save();
    log.log(`channel follow: now following ${meta?.name || 'vortex channel'} (${jid})`);
    return { followed: true, jid };
  } catch (e) {
    // never block startup; flag stays unset so next boot retries
    log.log(`channel follow failed, will retry next boot: ${e.message}`);
    return { failed: e.message };
  }
}

module.exports = { followChannel, inviteCode, _resetAttempt: () => { attempted = false; } };
