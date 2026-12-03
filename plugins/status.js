const msgcache = require('../lib/msgcache');
const utils = require('../lib/utils');
const { num, sameUser, getTargets } = require('../lib/group');

const { findMedia, downloadMedia } = utils;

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
  ],
};
