/**
 * IDs of messages the bot itself sent. Because the bot runs as a linked device, its own
 * messages can echo back as "fromMe" events; this lets us ignore them.
 *
 * Riri-sent IDs are tracked separately: EVERY bot message (a game board, the
 * menu, a download) lands in `ids`, but only Riri's own conversational
 * replies land in `ririIds`. AI reply-continuity must use the latter -
 * quoting a Word Grid board to type a guess ("rise", "run") is not replying
 * to Riri, and treating it as such made her answer game guesses in self-chat
 * even though nobody spawned her (Tee, 2027-01-02 screenshot).
 */
const ids = new Set();
const ririIds = new Set();

function remember(set, id) {
  if (!id) return;
  set.add(id);
  if (set.size > 1000) set.delete(set.values().next().value);
}

function add(id) {
  remember(ids, id);
}

function addRiri(id) {
  remember(ids, id);
  remember(ririIds, id);
}

module.exports = {
  add,
  has: (id) => ids.has(id),
  addRiri,
  hasRiri: (id) => ririIds.has(id),
};
