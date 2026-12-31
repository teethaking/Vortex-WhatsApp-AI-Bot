const store = require('./store');

/** .autoread on = bot marks incoming messages read; OFF by default so phone notifications stay normal. */
function autoreadEnabled() {
  return store.db.autoRead === true;
}

/**
 * Message keys safe to mark read from a messages.upsert batch.
 * Only fresh, incoming, real chat messages: never own messages, history
 * replays, statuses/newsletters (viewing those is a separate choice),
 * reactions, or undecryptable stubs.
 */
function keysToMarkRead(messages, type, now = Date.now()) {
  if (!autoreadEnabled() || type !== 'notify' || !Array.isArray(messages)) return [];
  const seen = new Set();
  const keys = [];
  for (const msg of messages) {
    const key = msg?.key;
    if (!key?.id || !key.remoteJid || key.fromMe) continue;
    if (key.remoteJid === 'status@broadcast' || key.remoteJid.endsWith('@newsletter')) continue;
    if (!msg.message || msg.message.reactionMessage || msg.messageStubType) continue;
    const age = now / 1000 - Number(msg.messageTimestamp || 0);
    if (!(age >= -30 && age <= 90)) continue; // fresh only, never clear a backlog
    const dedupe = `${key.remoteJid}:${key.id}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    keys.push(key);
  }
  return keys;
}

module.exports = { autoreadEnabled, keysToMarkRead };
