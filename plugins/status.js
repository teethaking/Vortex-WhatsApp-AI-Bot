const msgcache = require('../lib/msgcache');
const store = require('../lib/store');
const utils = require('../lib/utils');
const { num, sameUser, getTargets } = require('../lib/group');

const { findMedia, downloadMedia, getText, isViewOnce } = utils;

const ago = (ts) => {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

/**
 * All the number forms a target could appear under, so a status posted as an @lid id
 * still matches a phone number the user typed (and vice versa).
 */
async function candidateNums(ctx, target) {
  const out = new Set([num(target)]);
  if (!ctx.isGroup) return out;
  const meta = await ctx.sock.groupMetadata(ctx.jid).catch(() => null);
  const p = meta?.participants?.find((x) => sameUser(x, target));
  for (const j of [p?.id, p?.lid, p?.phoneNumber]) if (j) out.add(num(j));
  return out;
}

/** The newest cached status from any of these numbers, or null. */
function latestStatus(nums) {
  for (const s of msgcache.listStatuses()) {
    if (nums.has(num(s.msg.key.participant))) return s;
  }
  return null;
}


// ---- reply "send" status saver (v3.2.4) ----
// Someone views the bot account's status, replies "send" (WhatsApp delivers
// that as a DM quoting the status, contextInfo.remoteJid=status@broadcast),
// and the bot DMs that exact status photo/video back to them. Also works
// quoting any media in chat with bare "send", or .send as a command.
// Privacy: the public only ever gets the BOT ACCOUNT'S OWN statuses back
// (they already viewed it) - never a third party's status, never view-once.
// Private mode still silences everything else; this one exception can be
// turned off with .statussend off.
const SEND_TRIGGER = /^(?:pls\s+|please\s+)?send(?:\s+(?:me|pls|please|abeg))?[.!]?$/i;
const RATE_MAX = 5; // per requester per window
const RATE_WINDOW_MS = 10 * 60 * 1000;
const rateHits = new Map(); // number -> [timestamps]
const recentSent = new Map(); // sender|stanzaId -> ts (double-tap guard)

function rateLimited(number) {
  const now = Date.now();
  const arr = (rateHits.get(number) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) { rateHits.set(number, arr); return true; }
  arr.push(now);
  rateHits.set(number, arr);
  return false;
}

async function sendQuoted(ctx) {
  const q = ctx.quoted;
  if (!q) return false;
  const privileged = ctx.isOwner || ctx.isSudo;
  const isStatus = q.remoteJid === 'status@broadcast';
  const cached = q.stanzaId && (msgcache.get('status@broadcast', q.stanzaId) || msgcache.find(q.stanzaId));

  // Bot identity in every form WhatsApp may use: phone jid, @lid, device
  // suffix, owner number. Cache lid/number so later forms still match.
  if (ctx.sock.user?.lid) store.db.botLid = num(ctx.sock.user.lid);
  if (ctx.sock.user?.id) store.db.botNumber = num(ctx.sock.user.id);
  const botIds = new Set([
    num(ctx.sock.user?.id), num(ctx.sock.user?.lid),
    store.db.botNumber, store.db.botLid, ctx.config.ownerNumber,
  ].filter(Boolean));
  const posterIds = [
    q.participant, cached?.key?.participant, cached?.key?.participantAlt,
    cached?.key?.remoteJidAlt,
  ].map(num).filter(Boolean);
  // A status reply is delivered by WhatsApp into the POSTER's DM, so a
  // status@broadcast quote arriving in a DM is a reply to this account's
  // own status by routing, whatever id form the participant carries.
  const ownStatus = isStatus && (!ctx.isGroup || posterIds.some((id) => botIds.has(id)));

  // Discreet by design (tee dec 29): this must look like the person simply
  // sent the status. No explanatory text, no branding, no refusal, no
  // rate-limit/toggle/error messages - failures are silent, success is
  // bare media with only its original caption.
  const mode = store.db.mode || ctx.config.mode;
  if (mode === 'private' && !privileged && !(ownStatus && store.db.statusSend !== false)) return true;
  if (isStatus && store.db.statusSend === false && !privileged) return true;
  if (isStatus && !ownStatus && !privileged) return true; // third-party: silent

  const sourceMsg = cached?.message || q.message;
  if (isViewOnce(sourceMsg) && !privileged) return true;

  const senderNum = num(ctx.sender);
  const dedupeKey = `${senderNum}|${q.stanzaId || ''}`;
  if (q.stanzaId && Date.now() - (recentSent.get(dedupeKey) || 0) < 60 * 1000) return true;
  if (!privileged && rateLimited(senderNum)) return true;

  const botNum = num(ctx.sock.user?.id) || store.db.botNumber;
  const dest = ctx.fromMe ? `${botNum}@s.whatsapp.net` : ctx.isGroup ? ctx.sender : ctx.jid;
  const media = findMedia(sourceMsg) || findMedia(q.message);
  try {
    if (!media) {
      const text = getText(sourceMsg).trim();
      if (!text) return true;
      await ctx.sock.sendMessage(dest, { text });
    } else {
      const declared = Number(media.node.fileLength || 0);
      if (declared > 64 * 1024 * 1024) return true;
      const buf = await utils.downloadMedia(media);
      if (!buf.length) return true;
      const caption = media.node.caption || undefined;
      if (media.type === 'image') await ctx.sock.sendMessage(dest, { image: buf, caption });
      else if (media.type === 'video') await ctx.sock.sendMessage(dest, { video: buf, caption });
      else if (media.type === 'audio') await ctx.sock.sendMessage(dest, { audio: buf, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus', ptt: !!media.node.ptt });
      else if (media.type === 'sticker') await ctx.sock.sendMessage(dest, { sticker: buf });
      else if (media.type === 'document') await ctx.sock.sendMessage(dest, { document: buf, mimetype: media.node.mimetype || 'application/octet-stream', fileName: media.node.fileName || 'file' });
      else return true;
    }
    if (q.stanzaId) recentSent.set(dedupeKey, Date.now());
  } catch (e) {
    console.error('send-status failed:', e.message); // silent in chat
  }
  return true;
}

module.exports = {
  commands: [
    {
      name: 'savestatus',
      aliases: ['getstatus'],
      cat: 'Media',
      desc: 'Save a contact\'s status (photo/video): .savestatus @user — sends it to your DM. With no name, lists whose statuses I have.',
      async run(ctx) {
        if (!(ctx.isOwner || ctx.isSudo)) return ctx.reply('Only the owner or sudo users can save statuses.');

        const targets = getTargets(ctx);
        const statuses = msgcache.listStatuses();

        if (!targets.length) {
          if (!statuses.length) {
            return ctx.reply(
              'I have no recent statuses saved. I only see statuses posted while I am online — ' +
                `you can also react to a status with ${ctx.config.prefix}reactsave emojis to save it while viewing it.`
            );
          }
          const seen = new Set();
          const lines = [];
          for (const s of statuses) {
            const n = num(s.msg.key.participant);
            if (seen.has(n) || lines.length >= 10) continue;
            seen.add(n);
            lines.push(`+${n} — ${ago(s.ts)}`);
          }
          return ctx.reply(`*Recent statuses I have:*\n${lines.join('\n')}\n\nSave one with ${ctx.config.prefix}savestatus @user`);
        }

        // Statuses are personal: send them to the requester's DM, never into a group.
        const dest = ctx.isGroup ? ctx.sender : ctx.jid;
        let sent = 0;
        for (const target of targets) {
          const nums = await candidateNums(ctx, target);
          const hit = latestStatus(nums);
          if (!hit) {
            await ctx.reply(
              `I don't have a recent status from +${num(target)}. I only see statuses posted while I'm online — ` +
                'react to the status with a save emoji while viewing it to save it.'
            );
            continue;
          }
          const media = findMedia(hit.msg.message);
          const from = num(hit.msg.key.participant);
          try {
            const buf = await downloadMedia(media);
            if (!buf.length) throw new Error('the downloaded file is empty');
            const label = `Status from +${from} (${ago(hit.ts)})`;
            if (media.type === 'image') await ctx.sock.sendMessage(dest, { image: buf, caption: label });
            else if (media.type === 'video') await ctx.sock.sendMessage(dest, { video: buf, caption: label });
            else if (media.type === 'audio') await ctx.sock.sendMessage(dest, { audio: buf, mimetype: media.node.mimetype || 'audio/ogg; codecs=opus' });
            else throw new Error('unsupported media type');
            sent++;
          } catch (e) {
            console.error('savestatus failed:', e.message);
            await ctx.reply(
              `Could not download that status from +${from} anymore — WhatsApp may have deleted it. ` +
                'React to the status with a save emoji while viewing it to save it.'
            );
          }
        }
        if (sent && dest !== ctx.jid) await ctx.reply(`Saved ${sent} status(es) to your DM.`);
      },
    },
    {
      name: 'send',
      aliases: ['sendme', 'sendstatus'],
      cat: 'Media',
      desc: 'Status saver: reply "send" to my status and I DM it to you. Or quote any photo/video with .send to get it in your DM.',
      async run(ctx) {
        if (!ctx.quoted) return; // discreet: no help text in chat
        await sendQuoted(ctx);
      },
    },
    {
      name: 'statussend',
      aliases: ['sendtoggle'],
      cat: 'Media',
      owner: true,
      desc: 'Turn the reply-"send" status saver on/off for everyone: .statussend on | off',
      async run(ctx) {
        const arg = (ctx.args[0] || '').toLowerCase();
        if (arg === 'on' || arg === 'off') {
          store.db.statusSend = arg === 'on';
          store.save();
        }
        return ctx.reply(`Status saver (reply "send" to my status) is ${store.db.statusSend !== false ? 'ON ✅ anyone can request my statuses' : 'OFF ⛔ owner/sudo only'}.`);
      },
    },
  ],

  // Bare "send" quoting a status/media. Prefixed .send is the command above,
  // so the listener ignores prefixed text to avoid double-sending.
  async onMessage(ctx) {
    if (ctx.responses > 0 || !ctx.quoted) return;
    const text = getText(ctx.msg.message).trim();
    if (text.startsWith(ctx.config.prefix)) return;
    if (!SEND_TRIGGER.test(text)) return;
    await sendQuoted(ctx);
  },

  _test: { SEND_TRIGGER, rateLimited, sendQuoted },
};
