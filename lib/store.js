const fs = require('fs');
const path = require('path');

// Settings live inside the session volume (Railway gives each service only one
// volume, mounted at /app/session), so sudo/mode/etc survive redeploys. The
// session wipe (app.js) skips this folder, so a re-link keeps the settings.
const DIR = path.join(__dirname, '..', 'session', 'data');
const FILE = path.join(DIR, 'db.json');
const menuPath = path.join(DIR, 'menu.jpg');

const defaults = {
  sudo: [], // phone numbers (digits) allowed to use the bot
  stickerCmds: {}, // sticker sha256 (base64) -> command string, e.g. "vv me"
  menuImage: false, // true when data/menu.jpg exists
  mode: null, // "private" | "public" (null = use .env MODE)
  timers: [], // pending close/open/re-add jobs (survive restarts)
  activity: {}, // groupJid -> { number: lastMessageMs }
  antiDelete: false, // forward deleted messages to the owner DM
  antiDeleteMode: 'private', // where deleted messages go: 'private' (owner DM) or 'chat' (the chat they were deleted from)
  antiEdit: false, // forward edited messages (before/after) to the owner DM
  gameScores: {}, // chatJid -> { number: { name, points, wins } }
  statusSend: true, // reply "send" to the bot's own status -> bot DMs that status to the requester (.statussend off stops it)
  xvidDownload: false, // adult-site downloads (.dl xvideos link): OFF by default, owner opts in with .xvid on knowing ban/age risk
  reactSave: true, // react to a photo/video/voice note/status with a save emoji to get it in your DM
  cmdReactions: true, // bot emoji reactions everywhere (.save/status/vote/games). .reactions off = none, discreet saves
  autoRead: false, // .autoread on marks incoming messages read; OFF by default so phone notifications stay normal
  saveEmojis: ['😍', '🔥', '💾', '📥', '👍'],
  groupCfg: {}, // groupJid -> { welcome, goodbye, antilink, antiword, warns, filters }
  afk: null, // { since, reason } while the owner is away
  aiChats: {}, // chatJid -> true when the AI assistant is on in that chat
  aiDisabled: false, // global AI kill switch (.ai disable): Riri/.ask/tools silent everywhere, commands still work
  aiChatAll: {}, // chatJid -> true when the AI replies to every message in that chat (.aichat)
  aiMode: {}, // chatJid -> "private" (owner + sudo only) | "group" (anyone). Default is group.
  lastSha: null, // newest GitHub commit the owner has been told about
  appliedSha: null, // commit installed by .update
  channelFollowed: {}, // inviteCode -> { jid, at } once auto-follow succeeds
  aiGrants: {}, // chatJid -> { number: expiresAtMs } standing permission for AI actions
  economy: {}, // number -> { name, wallet, bank, inv, lastDaily, lastWork, lastRob, streak }
};

fs.mkdirSync(DIR, { recursive: true });

let db = { ...defaults };
try {
  db = { ...defaults, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
} catch {
  /* first run */
}

function saveNow() {
  try {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
    fs.renameSync(tmp, FILE);
  } catch (e) {
    console.error('store save failed:', e.message);
  }
}

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(saveNow, 1500);
}

process.on('exit', saveNow);

module.exports = { db, save, saveNow, DIR, menuPath };
