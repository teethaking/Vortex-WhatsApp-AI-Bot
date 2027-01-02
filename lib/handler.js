const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('./store');
const sent = require('./sent');
const { active: activeGames } = require('./games/engine');
const { getText, getQuoted, unwrap } = require('./utils');

const commands = new Map(); // name/alias -> command
const unique = new Set(); // unique command objects (for the menu)
const listeners = []; // {name, fn, passive} plugins that want every message
const groupListeners = []; // plugins that want join/leave/promote events
const reactionListeners = []; // plugins that want emoji reactions

// Passive listeners only observe (activity, anti-delete memory, view-once
// auto-save to the owner's DM); they never answer in the chat, so they run
// even after another listener has already replied. Every other listener is
// a potential responder, and only ONE responder may answer a message
// (v3.0.1: Riri + a command/filter/game/AFK notice used to double-reply).
const PASSIVE_LISTENERS = new Set(['antidelete', 'group', 'viewonce', 'status']); // status: reply-"send" saver, self-gates private mode (own statuses only)

// Inbound dedupe: WhatsApp can redeliver the same message (reconnect,
// notify + append, retry), and each redelivery used to run the whole
// handler again - two replies to one message, images especially.
const seenMessages = new Map(); // remoteJid|id -> first-seen timestamp
const SEEN_TTL_MS = 10 * 60 * 1000;
function alreadyHandled(jid, id) {
  if (!id) return false;
  const now = Date.now();
  if (seenMessages.size > 2000) {
    for (const [k, at] of seenMessages) if (now - at > SEEN_TTL_MS) seenMessages.delete(k);
  }
  const key = `${jid}|${id}`;
  if (seenMessages.has(key)) return true;
  seenMessages.set(key, now);
  return false;
}

const num = (jid) => (jid || '').split('@')[0].split(':')[0];
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function loadPlugins() {
  const dir = path.join(__dirname, '..', 'plugins');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
    let plugin;
    try {
      plugin = require(path.join(dir, file));
    } catch (e) {
      console.error(`Plugin ${file} failed to load, skipping it: ${e.message.split('\n')[0]}`);
      continue;
    }
    const category = cap(path.basename(file, '.js'));
    for (const cmd of [].concat(plugin.commands || [])) {
      cmd.cat = cmd.cat || category;
      unique.add(cmd);
      commands.set(cmd.name, cmd);
      for (const a of cmd.aliases || []) commands.set(a, cmd);
    }
    if (typeof plugin.onMessage === 'function') {
      const name = path.basename(file, '.js');
      listeners.push({ name, fn: plugin.onMessage, passive: PASSIVE_LISTENERS.has(name) });
    }
    if (typeof plugin.onGroupUpdate === 'function') groupListeners.push(plugin.onGroupUpdate);
    if (typeof plugin.onReaction === 'function') reactionListeners.push(plugin.onReaction);
  }
  // The AI answers last: moderation, filters, games and AFK notices get
  // first claim on a message, and the one-response gate below then keeps
  // Riri silent if any of them already replied.
  listeners.sort((a, b) => (a.name === 'ai') - (b.name === 'ai'));
  console.log(`Loaded ${unique.size} commands`);
}

const getCommand = (name) => commands.get(name);

function isOwnerJid(jid) {
  return !!config.ownerNumber && num(jid) === config.ownerNumber;
}

async function handle(sock, msg) {
  if (!msg.message) return;
  const jid = msg.key.remoteJid;
  if (jid === 'status@broadcast') return;
  if (sent.has(msg.key.id)) return; // our own bot message echoing back
  if (alreadyHandled(jid, msg.key.id)) return; // redelivery of a handled message

  // WhatsApp may identify a group member by an @lid id, with the real
  // phone jid in participantAlt (DMs: remoteJidAlt). Resolve to the phone
  // jid so sudo checks, game scores and @mentions use the real number -
  // an @lid sender otherwise matches no sudo and tags as a nonsense number.
  const rawSender = msg.key.participant || jid;
  const altSender = msg.key.participant ? msg.key.participantAlt : msg.key.remoteJidAlt;
  const sender =
    rawSender.endsWith('@lid') && altSender && altSender.endsWith('@s.whatsapp.net') ? altSender : rawSender;
  const fromMe = !!msg.key.fromMe;
  const isOwner = fromMe || isOwnerJid(sender) || (!!sock.user?.lid && num(rawSender) === num(sock.user.lid));
  const isSudo = !isOwner && store.db.sudo.includes(num(sender));

  // Private mode gate, decided before anything can answer: only the owner
  // and sudo users may trigger the bot - any command (group commands and
  // `public: true` ones included), the AI, filters, games, AFK notices.
  // Everyone else gets total silence, in groups and DMs: no "make me a
  // group admin" / "owner only" error replies either. (Dec 24 leak: a
  // non-sudo group member ran .mute/.kick because group commands and
  // public commands were exempt from this gate.) Passive listeners still
  // observe - anti-delete memory, activity tracking, view-once auto-save
  // to the owner's DM never answer in the chat. Public mode is unchanged.
  const mode = store.db.mode || config.mode;
  const privateBlocked = mode === 'private' && !isOwner && !isSudo;
  // Game exception (2027-01-02, Word Grid in a GC): once a game is running
  // in a chat, ANYONE there may join/play it - guesses, .join/.leave, the
  // game command itself (status/already-running reply) and .endgame (its
  // own host/admin check still applies) - sudo or not, private mode or not.
  // Starting a game in private mode stays owner/sudo, and everything else
  // (commands, Riri, filters) stays silent for non-sudo as before.
  const gameRunning = !!activeGames.get(jid) && !activeGames.get(jid).over;

  // Count visible messages sent back into this chat while handling this
  // one inbound message, whichever path sends them (ctx.reply, a command
  // via run_bot_command, a media action, a filter...). Deletes, reactions
  // and edits are not replies. Sends to other chats (owner DMs) don't count.
  const ctx = {
    responses: 0,
    sock: new Proxy(sock, {
      get(target, prop) {
        if (prop === 'sendMessage') {
          return async (to, content, opts) => {
            const res = await target.sendMessage(to, content, opts);
            if (to === jid && content && !content.delete && !content.react && !content.edit) ctx.responses++;
            return res;
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
    msg,
    jid,
    sender,
    isOwner,
    isSudo,
    fromMe,
    // who is speaking, even for messages sent from the owner's own phone (no participant on those)
    player: {
      jid: fromMe ? `${num(sock.user?.id)}@s.whatsapp.net` : sender,
      name: msg.pushName || (fromMe ? config.ownerName : num(sender)),
    },
    isGroup: jid.endsWith('@g.us'),
    quoted: getQuoted(msg.message),
    content: unwrap(msg.message),
    reply: (text) => ctx.sock.sendMessage(jid, { text }, { quoted: msg }),
    commands: unique,
    getCommand,
    config,
  };

  // Passive listeners (activity tracking, auto view-once save) run for
  // everyone. Responder listeners run only until one of them has replied:
  // one inbound message gets one response, never a filter/game/AFK reply
  // plus Riri on top. (A typed .command still runs below - the AI and the
  // other responders all ignore prefixed text.)
  for (const { name, fn, passive } of listeners) {
    // Private mode: no AI/filter/AFK replies to others. The games listener
    // is the one exception while a game runs here, so non-sudo guesses claim.
    if (!passive && privateBlocked && !(name === 'games' && gameRunning)) continue;
    if (!passive && ctx.responses > 0) continue;
    try {
      await fn(ctx);
    } catch (e) {
      console.error('listener error:', e.message);
    }
  }

  let text = getText(msg.message).trim();

  // A sticker bound to a command (.setcmd) runs that command, for owner/sudo only.
  if (!text && ctx.content.stickerMessage && (isOwner || isSudo)) {
    const hash = Buffer.from(ctx.content.stickerMessage.fileSha256 || []).toString('base64');
    const bound = hash && store.db.stickerCmds[hash];
    if (bound) text = config.prefix + bound;
  }

  if (!text.startsWith(config.prefix)) return;

  const [rawName, ...rest] = text.slice(config.prefix.length).trim().split(/\s+/);
  const cmd = commands.get((rawName || '').toLowerCase());
  if (!cmd) return;

  // Private mode: total silence for non-owner/sudo - every command, no
  // exceptions for group or `public: true` commands, and no error reply.
  // Sole exception: game-participation commands (flagged `game: true`)
  // while a game is already running in this chat, so anyone can join/play.
  if (privateBlocked && !(cmd.game && gameRunning)) return;

  // Owner commands are owner-only, except ones flagged `sudo: true`
  // (hidden .updatev self-test), which sudo users may also run.
  if (cmd.owner && !isOwner && !(cmd.sudo && isSudo)) return ctx.reply('This command is for the bot owner only.');

  ctx.args = rest;
  ctx.text = rest.join(' ');

  try {
    await sock.sendPresenceUpdate('composing', jid).catch(() => {});
    await cmd.run(ctx);
  } catch (e) {
    console.error(`[${cmd.name}]`, e);
    const disk = require('./disk');
    if (disk.isEnospc(e)) {
      try { disk.cleanup({ aggressive: true }); } catch { /* best effort */ }
      if (!e.reported && !e.silent) await ctx.reply('Server storage quota hit — caches cleaned, but that file is still too big to store here. Try a shorter video.');
    } else if (!e.reported && !e.silent) await ctx.reply(`Something went wrong with ${config.prefix}${cmd.name}: ${e.message.split('\n')[0]}`);
  }
}

/** Someone joined / left / was promoted / demoted in a group. */
async function handleGroupParticipants(sock, ev) {
  for (const fn of groupListeners) {
    try {
      await fn(sock, ev);
    } catch (e) {
      console.error('group listener error:', e.message);
    }
  }
}

/** An emoji reaction. Only the owner / sudo users (or the owner's own phone) can trigger actions. */
async function handleReaction(sock, msg, reaction) {
  if (sent.has(msg.key.id)) return;
  const jid = msg.key.remoteJid;
  // WhatsApp may identify a group member by an @lid id, with the real
  // phone jid in participantAlt (DMs: remoteJidAlt). Resolve to the phone
  // jid so sudo checks, game scores and @mentions use the real number -
  // an @lid sender otherwise matches no sudo and tags as a nonsense number.
  const rawSender = msg.key.participant || jid;
  const altSender = msg.key.participant ? msg.key.participantAlt : msg.key.remoteJidAlt;
  const sender =
    rawSender.endsWith('@lid') && altSender && altSender.endsWith('@s.whatsapp.net') ? altSender : rawSender;
  const fromMe = !!msg.key.fromMe;
  const isOwner = fromMe || isOwnerJid(sender) || (!!sock.user?.lid && num(rawSender) === num(sock.user.lid));
  const isSudo = !isOwner && store.db.sudo.includes(num(sender));
  if (!reaction.text || !(isOwner || isSudo)) return;
  const ev = { sock, msg, jid, sender, fromMe, isOwner, isSudo, emoji: reaction.text, target: reaction.key, config };
  for (const fn of reactionListeners) {
    try {
      await fn(ev);
    } catch (e) {
      console.error('reaction listener error:', e.message);
    }
  }
}

module.exports = { loadPlugins, handle, handleGroupParticipants, handleReaction, commands: unique, _alreadyHandled: alreadyHandled };
