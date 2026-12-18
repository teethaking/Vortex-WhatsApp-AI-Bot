const { makeSticker, toImage, extractAudio, MAX_SOUND_SECONDS } = require('../lib/sticker');
const { sendSoundSticker } = require('../lib/soundsticker');
const { findMedia, downloadMedia, URL_RE, getText } = require('../lib/utils');
const { downloadVideoBuffer, downloadImageBuffer } = require('../lib/actions');

/** Find media on the message itself or on the message it replies to. */
function pickMedia(ctx) {
  return findMedia(ctx.msg.message) || (ctx.quoted && findMedia(ctx.quoted.message));
}

/** A link from the command text, or from the quoted message. */
function pickUrl(ctx) {
  const own = ctx.text.match(URL_RE);
  if (own) return { url: own[0], rest: ctx.text.replace(URL_RE, '').trim() };
  if (ctx.quoted) {
    const q = getText(ctx.quoted.message).match(URL_RE);
    if (q) return { url: q[0], rest: ctx.text };
  }
  return null;
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif)(\?|#|$)/i;

/** Download a video from a link for sticker-making. Returns { buf, seconds }. */
async function videoFromLink(url, maxSeconds) {
  return downloadVideoBuffer(url, maxSeconds);
}

module.exports = {
  commands: [
    {
      name: 'sticker',
      aliases: ['s', 'stik'],
      desc: 'Reply to (or send with caption) an image/video/gif to make a sticker. Also works from a link: .s <video or image link>. Add "crop" for a square crop. Usage: .s [pack|author]',
      async run(ctx) {
        const media = pickMedia(ctx);
        if (media) {
          if (!['image', 'video', 'sticker'].includes(media.type)) {
            return ctx.reply('Reply to an image, short video or GIF with .s');
          }
          if (media.type === 'video' && (media.node.seconds || 0) > 20) {
            return ctx.reply('Video is too long. Keep it under 20 seconds.');
          }

          const crop = /\bcrop\b/i.test(ctx.text);
          const names = ctx.text.replace(/\bcrop\b/i, '').trim();
          const [pack, author] = names.includes('|') ? names.split('|').map((s) => s.trim()) : [];

          const sticker = await makeSticker(await downloadMedia(media), {
            kind: media.type,
            crop,
            pack: pack || ctx.config.stickerPack,
            author: author || ctx.config.stickerAuthor,
          });
          return ctx.sock.sendMessage(ctx.jid, { sticker }, { quoted: ctx.msg });
        }

        // No media attached: try a link instead.
        const link = pickUrl(ctx);
        if (!link) return ctx.reply('Reply to an image, short video or GIF with .s, or give me a link: .s <link>');

        const crop = /\bcrop\b/i.test(link.rest);
        const names = link.rest.replace(/\bcrop\b/i, '').trim();
        const [pack, author] = names.includes('|') ? names.split('|').map((s) => s.trim()) : [];
        const opts = {
          crop,
          pack: pack || ctx.config.stickerPack,
          author: author || ctx.config.stickerAuthor,
        };

        await ctx.reply('⬇️ Downloading...');
        if (IMAGE_EXT.test(link.url)) {
          const buf = await downloadImageBuffer(link.url);
          const sticker = await makeSticker(buf, { kind: 'image', ...opts });
          return ctx.sock.sendMessage(ctx.jid, { sticker }, { quoted: ctx.msg });
        }
        const { buf, seconds } = await videoFromLink(link.url, 20);
        if (seconds > 20) return ctx.reply('Video is too long. Keep it under 20 seconds.');
        const sticker = await makeSticker(buf, { kind: 'video', ...opts });
        await ctx.sock.sendMessage(ctx.jid, { sticker }, { quoted: ctx.msg });
      },
    },
    {
      name: 's+a',
      aliases: ['stickersound'],
      desc: 'Reply to a video (or send one with this caption) to make an animated sticker WITH its sound. Also works from a link: .s+a <video link>. Videos up to 12 seconds. If the video has no audio it comes back as a normal sticker.',
      async run(ctx) {
        const media = pickMedia(ctx);
        if (media) {
          if (media.type !== 'video') {
            return ctx.reply('Reply to a video with .s+a to make a sticker with sound');
          }
          if ((media.node.seconds || 0) > 12) {
            return ctx.reply('Video is too long for a sound sticker. Keep it under 12 seconds.');
          }

          const names = ctx.text.trim();
          const [pack, author] = names.includes('|') ? names.split('|').map((s) => s.trim()) : [];
          const buf = await downloadMedia(media);
          const sticker = await makeSticker(buf, {
            kind: 'video',
            crop: false,
            pack: pack || ctx.config.stickerPack,
            author: author || ctx.config.stickerAuthor,
          });
          const sound = await extractAudio(buf, Math.min(media.node.seconds || 0, MAX_SOUND_SECONDS));
          if (!sound) {
            await ctx.reply('That video has no audio, sending it as a normal sticker.');
            return ctx.sock.sendMessage(ctx.jid, { sticker }, { quoted: ctx.msg });
          }
          return sendSoundSticker(ctx.sock, ctx.jid, { sticker, ...sound }, { quoted: ctx.msg });
        }

        // No video attached: try a link instead.
        const link = pickUrl(ctx);
        if (!link) return ctx.reply('Reply to a video with .s+a to make a sticker with sound, or give me a link: .s+a <video link>');
        if (IMAGE_EXT.test(link.url)) {
          return ctx.reply('That link is an image — .s+a needs a video. Use .s for images.');
        }

        const names = link.rest.trim();
        const [pack, author] = names.includes('|') ? names.split('|').map((s) => s.trim()) : [];
        await ctx.reply('⬇️ Downloading...');
        const { buf, seconds } = await videoFromLink(link.url, 12);
        if (seconds > 12) return ctx.reply('Video is too long for a sound sticker. Keep it under 12 seconds.');
        const sticker = await makeSticker(buf, {
          kind: 'video',
          crop: false,
          pack: pack || ctx.config.stickerPack,
          author: author || ctx.config.stickerAuthor,
        });
        const sound = await extractAudio(buf, Math.min(seconds || 0, MAX_SOUND_SECONDS));
        if (!sound) {
          await ctx.reply('That video has no audio, sending it as a normal sticker.');
          return ctx.sock.sendMessage(ctx.jid, { sticker }, { quoted: ctx.msg });
        }
        await sendSoundSticker(ctx.sock, ctx.jid, { sticker, ...sound }, { quoted: ctx.msg });
      },
    },
    {
      name: 'toimg',
      aliases: ['photo'], // 'img' belongs to .image (AI image generation)
      desc: 'Reply to a sticker to turn it into an image',
      async run(ctx) {
        const media = ctx.quoted && findMedia(ctx.quoted.message);
        if (!media || media.type !== 'sticker') return ctx.reply('Reply to a sticker with .toimg');
        const png = await toImage(await downloadMedia(media));
        await ctx.sock.sendMessage(ctx.jid, { image: png }, { quoted: ctx.msg });
      },
    },
  ],
};
