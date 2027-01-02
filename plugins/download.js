const actions = require('../lib/actions');
const music = require('../lib/music');
const xv = require('../lib/xv');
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
 * Adult-site download (.xv, reconciled with the old hidden .xvid):
 * on by default, persisted in-chat .xv on|off|status switch
 * (owner/sudo), XV_ENABLED=false in env is a hard-off over it,
 * private chats only — groups
 * are refused, never redirected to DM. Bare media, no caption/branding,
 * short errors in chat, full errors in logs. Strangers in public mode
 * still get a short refusal here because .xv is an explicit command;
 * the .dl adult path below stays silent for them (discreet).
 */
async function xvDownload(ctx, url) {
  const valid = xv.validateXvUrl(url);
  if (!valid) {
    await ctx.reply('only https xvideos.com links work here.').catch(() => {});
    return;
  }
  if (xv.urlBlocked(valid)) {
    await ctx.reply('that one is blocked.').catch(() => {});
    return;
  }
  try {
    await xv.downloadAndSend(ctx.sock, ctx.jid, valid);
  } catch (e) {
    console.error('xv download failed:', e.stderr || e.stack || e.message);
    await ctx.reply(xv.shortError(e)).catch(() => {});
  }
}

/**
 * .dl/.audio with an adult link: same gate as .xv, no bypass and no
 * duplicate downloader. Returns true when the url was adult (handled).
 * Non-privileged or group requests: silent in groups, short refusal in
 * DM only for owner/sudo (adult .dl stays discreet for others).
 */
async function adultDownload(ctx, url) {
  if (!actions.isXvid(url)) return false;
  const refusal = xv.permissionRefusal(ctx);
  if (refusal) {
    if ((ctx.isOwner || ctx.isSudo) && !ctx.isGroup) await ctx.reply(refusal).catch(() => {});
    return true;
  }
  await xvDownload(ctx, url);
  return true;
}

const pendingKey = (ctx) => `${ctx.jid}|${ctx.sender}`;

const xvStatus = (ctx) =>
  `xv is *${xv.enabled() ? 'ON' : 'OFF'}*` +
  (!xv.envEnabled()
    ? ' (hard-off: XV_ENABLED=false in env — the in-chat switch cannot override it)'
    : xv.switchOn() ? '' : ` (switched off — turn on with ${ctx.config.prefix}xv on)`) +
  `. usage: ${ctx.config.prefix}xv <xvideos.com link> or ${ctx.config.prefix}xv <search words>, then reply with a number within 2 minutes. switch: ${ctx.config.prefix}xv on|off|status. owner/sudo, private chat only, max ${xv.maxMb()}MB, 480p. 18+ only — whatsapp ban risk is yours.`;

async function runXv(ctx) {
  const input = ctx.text.trim();
  // In-chat switch: .xv on|off|status (owner/sudo, private chat,
  // persisted; XV_ENABLED=false in env stays a hard-off over it).
  if (/^(on|off|status)$/i.test(input)) {
    if (!(ctx.isOwner || ctx.isSudo)) {
      if (!ctx.isGroup) await ctx.reply('owner/sudo only.').catch(() => {});
      return;
    }
    if (ctx.isGroup) return ctx.reply('private chat only.');
    const arg = input.toLowerCase();
    if (arg === 'on' || arg === 'off') xv.setSwitch(arg === 'on');
    return ctx.reply(xvStatus(ctx));
  }
  const refusal = xv.permissionRefusal(ctx);
  if (refusal) {
    // Explicit .xv: owner/sudo always hear why; strangers only in DM
    // when it is enabled (disabled = silent for strangers).
    if ((ctx.isOwner || ctx.isSudo) || (xv.enabled() && !ctx.isGroup)) {
      await ctx.reply(refusal).catch(() => {});
    }
    return;
  }
  if (!input || /^help$/i.test(input)) {
    return ctx.reply(xvStatus(ctx));
  }
  const link = findUrl(ctx);
  if (link) return xvDownload(ctx, link);
  // Search words.
  if (xv.isBlockedContent(input)) return ctx.reply('that search is blocked.');
  let results;
  try {
    results = await xv.searchXv(input);
  } catch (e) {
    console.error('xv search failed:', e.stack || e.message);
    return ctx.reply('search failed. try again.');
  }
  if (!results.length) return ctx.reply('no results for that.');
  xv.setPending(pendingKey(ctx), results);
  const lines = results.map((r, i) => `${i + 1}. ${r.title}${r.duration ? ` (${r.duration})` : ''}\n${r.url}`);
  return ctx.reply(`${lines.join('\n\n')}\n\nreply with a number (1-${results.length}) within 2 minutes to download.`);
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
      // .xv replaces the old hidden .xvid (kept as alias, same gate).
      // Listed in the menu like any other command; using it stays
      // owner/sudo + private chat only (lib/xv.js permissionRefusal).
      name: 'xv',
      aliases: ['xvid'],
      desc: 'XVideos search/download (owner/sudo, private chat only): .xv <link or search words>, reply with a number; .xv on|off|status switch',
      run: runXv,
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
  /**
   * Numbered reply to a .xv search list. Only the same owner/sudo user,
   * same private chat, within 2 minutes; anything else is ignored so
   * plain numbers in normal chat/games are never hijacked.
   */
  async onMessage(ctx) {
    if (ctx.isGroup || !(ctx.isOwner || ctx.isSudo) || !xv.enabled()) return;
    const text = getText(ctx.msg.message).trim();
    if (!/^[1-5]$/.test(text)) return;
    const results = xv.takePending(pendingKey(ctx));
    if (!results) return;
    const pick = results[Number(text) - 1];
    if (!pick) return;
    xv.clearPending(pendingKey(ctx));
    await xvDownload(ctx, pick.url);
  },
  _test: { adultDownload, runXv, xvDownload, xvStatus },
};
