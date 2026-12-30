const store = require('./store');

/** .reactions off = bot adds NO emoji reactions anywhere (discreet saves). */
function reactionsEnabled() {
  return store.db.cmdReactions !== false;
}

/** True when an outgoing sendMessage payload is a reaction that must be dropped. */
function shouldDropReaction(content) {
  return !!(content && content.react && !reactionsEnabled());
}

module.exports = { reactionsEnabled, shouldDropReaction };
