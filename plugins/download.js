const actions = require('../lib/actions');
const music = require('../lib/music');
const store = require('../lib/store');
const { withDiskRetry } = require('../lib/disk');
const { findTrack } = music;
const { URL_RE, getText } = require('../lib/utils');

function findUrl(ctx) {
  const own = ctx.text.match(URL_RE);
  if (own) return own[0];
  if (ctx.quoted) {
    const q = getText(ctx.quoted.message).match(URL_RE);
    if (q) return q[0];
  }
  return null;
}

/** A link from the message, or the top YouTube hit when the user typed a name instead. */
async function resolveUrl(ctx) {
  const url = findUrl(ctx);
  if (url || !ctx.text.trim()) return url;
  const hit = await findTrack(ctx.text.trim());
  if (!hit) throw new Error(`No results for "${ctx.text.trim()}".`);
  await ctx.reply(`🎬 Found *${hit.title}*\n🔗 ${hit.url}`);
  return hit.url;
}

const SPOTIFY = /https?:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\/\w+/i;
const meta = (html, prop) => html.match(new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`, 'i'))?.[1]?.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');

/** "Song Artist" for a Spotify track link, read from the public page (no API key needed). */
async function spotifyQuery(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' } });
  if (!res.ok) throw new Error(`Spotify answered ${res.status}`);
  const html = await res.text();
  const title = meta(html, 'og:title');
  if (!title) throw new Error('Could not read that Spotify link.');
  const artist = (meta(html, 'og:description') || '').split(' · ')[0];
  return `${title} ${artist}`.trim();
}

/**
 * Adult-site download, discreet end to end (tee dec 29): off by default,
 * owner opts in with .xvid on. No menu entry, no "downloading" text, bare
 * media with no caption/branding, group requests land in the requester's
 * DM (never the group), failures silent in chat. Private mode already
 * silences strangers for every command in the handler.
 * Returns true when the url was adult (handled here, whatever happened).
 */
async function adultDownload(ctx, url) {
  if (!actions.isXvid(url)) return false;
  const privileged = ctx.isOwner || ctx.isSudo;
  if (store.db.xvidDownload !== true) {
    // Only the owner, only in DM, gets a hint. Everyone else: silence,
    // so nobody can tell the feature exists on a bot that has it off.
    if (privileged && !ctx.isGroup) await ctx.reply('that download is off on this bot. .xvid on to enable it (18+ only, whatsapp ban risk is yours).').catch(() => {});
    return true;
  }
  const dest = ctx.isGroup ? ctx.sender : ctx.jid;
  try {
    await withDiskRetry(() => actions.downloadVideo(ctx.sock, dest, url, undefined));
  } catch (e) {
    console.error('xvid download failed:', String(e.message).split('\n')[0]);
    if (privileged && !ctx.isGroup) await ctx.reply('could not fetch that one.').catch(() => {});
  }
  return true;
}

module.exports = {
  commands: [
    {
      name: 'dl',
      aliases: ['video', 'download', 'yt', 'ytv', 'tiktok', 'tt', 'ig', 'insta', 'fb', 'twitter', 'x', 'reddit', 'pin', 'pinterest'],
      desc: 'Download a video from a link (YouTube, TikTok, Instagram, Facebook, X, Reddit...) or a YouTube search',
      async run(ctx) {
        const url = await resolveUrl(ctx);
        if (!url) return ctx.reply(`Usage: ${ctx.config.prefix}dl <link or video name>  (or reply to a message with a link)`);
        if (await adultDownload(ctx, url)) return;
        await ctx.reply('⬇️ Downloading...');
        await withDiskRetry(() => actions.downloadVideo(ctx.sock, ctx.jid, url, ctx.msg));
      },
    },
    {
      // Hidden, never in menu/help. Owner: .xvid on|off|status.
      // Anyone (public mode / owner+sudo in private): .xvid <link>, and
      // only while the owner has it on. Same discreet path as .dl.
      name: 'xvid',
      aliases: [],
      hidden: true,
      desc: 'owner toggle',
      async run(ctx) {
        const arg = (ctx.args[0] || '').toLowerCase();
        const privileged = ctx.isOwner || ctx.isSudo;
        if (arg === 'on' || arg === 'off' || arg === 'status' || !arg) {
          if (!ctx.isOwner) return; // silent: feature stays invisible
          if (arg === 'on' || arg === 'off') {
            store.db.xvidDownload = arg === 'on';
            store.save();
          }
          const on = store.db.xvidDownload === true;
          const text = on
            ? 'xvid download is ON. .dl <xvideos link> works, lands in DM, nothing in menu. 18+ only — whatsapp can ban this number for adult content, that risk is yours. .xvid off to stop it.'
            : 'xvid download is OFF (default). .xvid on to enable it — 18+ only, whatsapp ban risk is yours.';
          // Confirmation to the owner's DM, never announced in a group.
          if (ctx.isGroup) await ctx.sock.sendMessage(ctx.sender, { text }).catch(() => {});
          else await ctx.reply(text);
          return;
        }
        const url = findUrl(ctx);
        if (!url) return; // silent
        if (await adultDownload(ctx, url)) return;
        if (privileged && !ctx.isGroup) await ctx.reply('that is not a supported link for this. use .dl for normal links.');
      },
    },
    {
      name: 'spotify',
      aliases: ['sp'],
      desc: 'Send a Spotify track as audio: .spotify <track link>',
      async run(ctx) {
        const link = (ctx.text.match(URL_RE) || [])[0] || (ctx.quoted && (getText(ctx.quoted.message).match(URL_RE) || [])[0]);
        if (!link || !SPOTIFY.test(link)) return ctx.reply(`Usage: ${ctx.config.prefix}spotify <open.spotify.com/track/... link>
(Albums and playlists are not supported, use ${ctx.config.prefix}play with a song name.)`);
        const q = await spotifyQuery(link.match(SPOTIFY)[0]);
        await ctx.reply(`🔎 Spotify track found: *${q}*. Fetching the audio...`);
        await music.playSong(ctx.sock, ctx.jid, q, ctx.msg, {});
      },
    },
    {
      name: 'audio',
      aliases: ['mp3', 'yta'],
      desc: 'Download just the audio of a link (or a YouTube search) as mp3',
      async run(ctx) {
        const url = await resolveUrl(ctx);
        if (!url) return ctx.reply(`Usage: ${ctx.config.prefix}audio <link or song name>`);
        if (actions.isXvid(url)) { await adultDownload(ctx, url); return; }
        await ctx.reply('🎧 Extracting audio...');
        await withDiskRetry(() => actions.downloadAudio(ctx.sock, ctx.jid, url, ctx.msg));
      },
    },
  ],
  _test: { adultDownload },
};
