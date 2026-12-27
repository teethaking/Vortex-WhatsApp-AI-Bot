const fs = require('fs');
const path = require('path');
const yts = require('yt-search');
const config = require('../config');
const store = require('./store');
const { tmpName, cleanup, URL_RE, run } = require('./utils');
const { ytdlp, explain } = require('./ytdlp');

const SEP = '|||';
const outTemplate = () => tmpName('x').replace(/\.x$/, '') + '.%(ext)s';
const lastLine = (s) => String(s || '').trim().split('\n').filter(Boolean).pop() || '';

const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);

/** YouTube video ID from a watch/shorts/youtu.be URL, or null. */
function videoIdOf(source) {
  const m = String(source || '').match(/(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

/**
 * Song cache keyed by video ID (v3.0.2): repeat requests are instant and
 * never touch YouTube, which also keeps the host IP off its bot radar.
 * LRU by mtime, capped by SONG_CACHE_MB (default 500MB).
 */
const cacheDir = () => process.env.SONG_CACHE_DIR || path.join(store.DIR, 'songcache');
const cacheCapBytes = () => (Number(process.env.SONG_CACHE_MB) || 500) * 1024 * 1024;
const CACHE_EXTS = ['m4a', 'mp3', 'aac'];
const cachePaths = (id, dir = cacheDir(), ext = 'mp3') => ({ mp3: path.join(dir, `${id}.${ext}`), meta: path.join(dir, `${id}.json`) });
const extOf = (file) => (path.extname(String(file || '')).slice(1) || 'mp3').toLowerCase();

function evictCache(dir = cacheDir(), cap = cacheCapBytes()) {
  let entries;
  try {
    entries = fs.readdirSync(dir).filter((f) => CACHE_EXTS.some((e) => f.endsWith(`.${e}`))).map((f) => {
      const p = path.join(dir, f);
      const st = fs.statSync(p);
      return { p, meta: p.replace(/\.[^.]+$/, '.json'), size: st.size, mtime: st.mtimeMs };
    });
  } catch { return; }
  let total = entries.reduce((s, e) => s + e.size, 0);
  for (const e of entries.sort((a, b) => a.mtime - b.mtime)) {
    if (total <= cap) break;
    total -= e.size;
    cleanup(e.p, e.meta);
  }
}

/** Cached song copied to a fresh tmp file (caller deletes the copy), or null. */
function cacheGet(id, dir = cacheDir()) {
  if (!id) return null;
  const meta = cachePaths(id, dir).meta;
  const mp3 = CACHE_EXTS.map((e) => cachePaths(id, dir, e).mp3).find((f) => fs.existsSync(f));
  if (!mp3) return null;
  try {
    if (!fs.statSync(mp3).size) return null;
    const info = JSON.parse(fs.readFileSync(meta, 'utf8'));
    const file = tmpName(extOf(mp3));
    fs.copyFileSync(mp3, file);
    const now = new Date();
    fs.utimesSync(mp3, now, now); // LRU touch
    return { title: info.title || '', uploader: info.uploader || '', file };
  } catch { return null; }
}

function cachePut(id, song, dir = cacheDir()) {
  if (!id || !song?.file) return;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const { mp3, meta } = cachePaths(id, dir, CACHE_EXTS.includes(extOf(song.file)) ? extOf(song.file) : 'mp3');
    fs.copyFileSync(song.file, mp3);
    fs.writeFileSync(meta, JSON.stringify({ title: song.title || '', uploader: song.uploader || '' }));
    evictCache(dir);
  } catch (e) {
    console.warn('song cache put failed:', e.message);
  }
}

/** Real duration in seconds via ffprobe, or 0 if unreadable. */
async function probeSeconds(file) {
  try {
    const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 30_000 });
    return Number(String(out).trim()) || 0;
  } catch { return 0; }
}

const WHATSAPP_SAFE_BYTES = 14 * 1024 * 1024;

/**
 * Verify a downloaded mp3 before sending: ffprobe must read a real duration
 * close to the expected one (a truncated download retries the next source
 * instead of sending broken audio), and anything over WhatsApp's safe size
 * is re-encoded down (96K, then 64K mono) rather than failing.
 */
async function verifyAudio(file, expectedSeconds = 0) {
  let current = file;
  // Direct m4a/mp3/aac from the source plays on WhatsApp as-is; converting
  // it to mp3 anyway cost ~5s a song on a small host (measured Dec 27).
  // Only other containers (opus/webm/ogg) get the ffmpeg pass.
  if (!CACHE_EXTS.includes(extOf(current))) {
    const out = tmpName('mp3');
    await run('ffmpeg', ['-y', '-v', 'error', '-i', current, '-vn', '-b:a', '128k', out], { timeout: 120_000 });
    cleanup(current);
    current = out;
  }
  for (const [bitrate, mono] of [[null, false], ['96k', false], ['64k', true]]) {
    if (bitrate) {
      if (fs.statSync(current).size <= WHATSAPP_SAFE_BYTES) break;
      const out = tmpName('mp3');
      await run('ffmpeg', ['-y', '-v', 'error', '-i', current, '-vn', '-b:a', bitrate, ...(mono ? ['-ac', '1'] : []), out], { timeout: 120_000 });
      cleanup(current);
      current = out;
    }
  }
  const seconds = await probeSeconds(current);
  const tolerance = Math.max(15, expectedSeconds * 0.15);
  if (seconds < 5 || (expectedSeconds > 0 && Math.abs(seconds - expectedSeconds) > tolerance)) {
    cleanup(current);
    throw new Error(`Downloaded audio failed verification (${Math.round(seconds)}s${expectedSeconds ? `, expected ~${Math.round(expectedSeconds)}s` : ''}).`);
  }
  return current;
}

function fmtViews(n) {
  n = Number(n) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(n);
}

function fmtTime(sec) {
  sec = Math.round(Number(sec) || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** Words that say nothing about which song it is (lyrics videos, uploads, mixes). */
const FILLER = new Set([
  'lyrics', 'lyric', 'official', 'audio', 'video', 'music', 'hd', 'hq', '4k',
  'full', 'song', 'remix', 'cover', 'version', 'slowed', 'reverb', 'sped',
  'remaster', 'remastered', 'explicit', 'live', 'visualizer', 'visualiser',
  'mv', 'ft', 'feat', 'featuring',
]);

/** Lowercased meaningful words of a title, for comparing two titles. */
function meaningfulWords(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !FILLER.has(w))
  );
}

/**
 * Do two titles name the same song? At least half of the words of the longer
 * title must be shared, so "Fever" matches "Wizkid - Fever" but not
 * "Saturday Night Fever" or "Fever - Dua Lipa". A remix or cover that clearly
 * names the same song still matches; a different song does not.
 */
function titlesMatch(expected, candidate) {
  const e = meaningfulWords(expected);
  const c = meaningfulWords(candidate);
  if (!e.size || !c.size) return false;
  const shared = [...e].filter((w) => c.has(w)).length;
  return shared / Math.max(e.size, c.size) >= 0.5;
}

/** YouTube search via the scraper (YouTube sometimes answers with an empty page, so try twice), then yt-dlp. */
async function search(query, limit = 10) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await withTimeout(yts({ query, pages: 1 }), 15_000);
      const vids = (r.videos || []).slice(0, limit).map((v) => ({
        id: v.videoId,
        url: v.url,
        title: v.title,
        author: v.author?.name || '',
        seconds: v.seconds || 0,
        views: v.views || 0,
        ago: v.ago || '',
        thumb: v.thumbnail || v.image || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
      }));
      if (vids.length) return vids;
    } catch (e) {
      console.warn('yt-search failed:', e.message);
    }
  }
  const out = await ytdlp(
    [`ytsearch${Math.min(limit, 5)}:${query}`, '--flat-playlist', '--simulate', '--print', `%(id)s${SEP}%(title)s${SEP}%(channel,uploader)s${SEP}%(duration)s${SEP}%(view_count)s`],
    { rungTimeout: 30_000 }
  );
  return out
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, title, author, seconds, views] = line.split(SEP);
      return { id, url: `https://www.youtube.com/watch?v=${id}`, title, author: author === 'NA' ? '' : author, seconds: Number(seconds) || 0, views: Number(views) || 0, ago: '', thumb: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` };
    });
}

/** Search hits that are real tracks (not live streams, not hours long), best first. */
async function findTracks(query) {
  const max = config.maxSongMinutes * 60;
  const hits = await search(query);
  return hits.filter((v) => v.seconds > 0 && v.seconds <= max);
}

/** Best search hit that is a real track (not a live stream, not hours long). */
async function findTrack(query) {
  return (await findTracks(query))[0] || null;
}

async function audioFrom(source, extra = [], expectedSeconds = 0) {
  const id = videoIdOf(source);
  const cached = cacheGet(id);
  if (cached) {
    try {
      cached.file = await verifyAudio(cached.file, expectedSeconds);
      return cached;
    } catch {
      // Stale/corrupt cache entry: drop it and fetch fresh below.
      cleanup(...CACHE_EXTS.map((e) => cachePaths(id, cacheDir(), e).mp3), cachePaths(id).meta);
    }
  }
  const stdout = await ytdlp(
    [
      source,
      // Prefer WhatsApp-ready m4a (~128k AAC) and keep it as-is: no -x
      // re-encode, no --embed-metadata ffmpeg pass. verifyAudio converts
      // only if the source gave opus/webm instead.
      '-f', 'bestaudio[ext=m4a][abr<=160]/bestaudio[abr<=160]/bestaudio/best',
      '--max-filesize', `${config.maxMb}M`,
      '--match-filter', `duration <= ${config.maxSongMinutes * 60}`,
      ...extra,
      '--print', `after_move:%(title)s${SEP}%(uploader)s${SEP}%(filepath)s`,
      '-o', outTemplate(),
    ],
    { rungTimeout: 90_000 }
  ).catch((e) => {
    // --max-downloads exits with 101 after a successful download
    if (e.code === 101 && e.stdout) return e.stdout;
    throw e;
  });
  const [title, uploader, file] = lastLine(stdout).split(SEP);
  if (!file || !fs.existsSync(file)) throw new Error('Nothing was downloaded.');
  const song = { title, uploader: uploader === 'NA' ? '' : uploader, file: await verifyAudio(file, expectedSeconds) };
  cachePut(id, song);
  return song;
}

/**
 * Download proxy fallback (v3.0.4): tee's proxy server holds the YouTube
 * cookies, so every bot that updates can fetch through it when its own
 * host IP is bot-flagged — cookies never ship in the bot or the repo.
 * Env wins; the defaults below get filled in once the proxy URL is final
 * so customers pick it up on a plain .update. The token is only a gate
 * against randoms (rate-limited server-side), not a secret worth hiding;
 * the cookies it protects never leave the proxy.
 */
const PROXY_DEFAULT_URL = ''; // e.g. https://vortex-play-proxy.example.com
const PROXY_DEFAULT_TOKEN = '';
const proxyUrl = () => (process.env.PLAY_PROXY_URL || PROXY_DEFAULT_URL).replace(/\/+$/, '');
const proxyToken = () => process.env.PLAY_PROXY_TOKEN || PROXY_DEFAULT_TOKEN;

/** Fetch a song via the proxy. Returns { title, uploader, file } or throws. */
async function proxyFetch({ url, query, expectedSeconds = 0 } = {}) {
  const base = proxyUrl();
  if (!base) throw new Error('play proxy not configured');
  const res = await fetch(`${base}/download`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${proxyToken()}` },
    body: JSON.stringify(url ? { url } : { query }),
    signal: AbortSignal.timeout(240_000),
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error || ''; } catch { /* non-json error body */ }
    throw new Error(`play proxy answered ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  const title = decodeURIComponent(res.headers.get('x-title') || '');
  const uploader = decodeURIComponent(res.headers.get('x-uploader') || '');
  const duration = Number(res.headers.get('x-duration')) || 0;
  const id = res.headers.get('x-video-id') || videoIdOf(url);
  const file = tmpName('mp3');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  try {
    const song = { title, uploader, file: await verifyAudio(file, expectedSeconds || duration) };
    cachePut(id, song);
    return song;
  } catch (e) {
    cleanup(file);
    throw e;
  }
}

/** Video title via YouTube oEmbed (no bot-wall on this endpoint), or null. */
async function youtubeTitle(url) {
  const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  return (await res.json()).title || null;
}

/** SoundCloud does not block datacenter IPs the way YouTube does, so it is the backup source. */
function soundcloud(query) {
  return audioFrom(`scsearch5:${query}`, ['-f', 'bestaudio[format_id!*=preview]', '-i', '--max-downloads', '1']);
}

/**
 * Download a song as mp3. Tries the YouTube hit, then alternate YouTube
 * uploads of the same song (a Topic/official-audio upload is often fetchable
 * when one upload is region/age-gated or bot-flagged), and only then
 * SoundCloud. Returns { title, uploader, file, source }; caller deletes
 * `file`. The SoundCloud fallback is checked against the YouTube hit (or the
 * query): if it does not name the same song, it is deleted and an error is
 * thrown instead of sending the wrong audio.
 */
async function fetchSong(track, query, alternates = []) {
  const errors = [];
  const candidates = [track, ...alternates.filter((a) => a?.url && a.id !== track?.id && titlesMatch(track?.title || query, a.title)).slice(0, 2)]
    .filter((t) => t?.url);
  for (const candidate of candidates) {
    try {
      return { ...(await audioFrom(candidate.url, [], candidate.seconds || 0)), source: 'YouTube' };
    } catch (e) {
      errors.push(e);
      console.warn(`YouTube download failed for "${candidate.title}": ${e.message}`);
    }
  }
  // Local YouTube chain blocked on this host: ask tee's proxy (it holds the
  // cookies) before settling for SoundCloud. Same title check as SoundCloud.
  if (proxyUrl()) {
    try {
      const via = await proxyFetch({
        url: track?.url,
        query: track?.url ? undefined : query,
        expectedSeconds: track?.seconds || 0,
      });
      if (titlesMatch(track?.title || query, via.title)) return { ...via, source: 'YouTube' };
      cleanup(via.file);
      console.warn(`play proxy returned wrong track "${via.title}", falling through to SoundCloud`);
    } catch (e) {
      errors.push(e);
      console.warn(`play proxy failed: ${e.message}`);
    }
  }
  let sc;
  try {
    sc = await soundcloud(track?.title ? `${track.title}` : query);
  } catch (e) {
    errors.push(e);
    throw new Error(explain(errors[0]));
  }
  if (!titlesMatch(track?.title || query, sc.title)) {
    cleanup(sc.file);
    throw new Error(`Couldn't find that exact track on SoundCloud either — try ${config.prefix}yts and ${config.prefix}play with the exact link.`);
  }
  return { ...sc, source: 'SoundCloud' };
}

function nowPlayingCard(t, prefix) {
  return [
    `╭──『 🎧 *ɴᴏᴡ ᴘʟᴀʏɪɴɢ* 』`,
    `│ 🎵 *${t.title}*`,
    t.author && `│ 👤 ${t.author}`,
    t.seconds && `│ ⏱️ ${fmtTime(t.seconds)}`,
    t.views && `│ 👁️ ${fmtViews(t.views)} views${t.ago ? ` · ${t.ago}` : ''}`,
    `│ 🔗 ${t.url}`,
    `╰──『 ⬇️ _sending audio..._ 』`,
    ``,
    `_${prefix}lyrics ${t.title.slice(0, 40)} for the words_`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function sendCard(sock, jid, track, quoted) {
  const caption = nowPlayingCard(track, config.prefix);
  try {
    const res = await fetch(track.thumb, { signal: AbortSignal.timeout(4_000) });
    if (!res.ok) throw new Error(String(res.status));
    const image = Buffer.from(await res.arrayBuffer());
    await sock.sendMessage(jid, { image, caption }, { quoted });
  } catch {
    await sock.sendMessage(jid, { text: caption }, { quoted });
  }
}

/** Search for a song (or take a link), send a now-playing card and the audio. Returns the title. */
async function playSong(sock, jid, query, quoted, { asDocument = false } = {}) {
  query = String(query || '').trim().slice(0, 200);
  if (!query) throw new Error('No song name given.');

  const link = query.match(URL_RE)?.[0];
  let track = null;
  let alternates = [];
  if (!link) {
    const hits = await findTracks(query);
    track = hits[0] || null;
    alternates = hits.slice(1);
  }

  // Card and download run together: the card (thumbnail fetch + WhatsApp
  // send) used to block the download from even starting.
  const cardPromise = track ? sendCard(sock, jid, track, quoted).catch(() => {}) : Promise.resolve();

  let song;
  try {
    if (link) {
      try {
        song = { ...(await audioFrom(link)), source: 'link' };
      } catch (e) {
        // YouTube link blocked on this host (Dec 27 Railway: bot-wall despite
        // fresh cookies). Proxy first if configured, then SoundCloud by the
        // video's real title — link plays used to just die here while name
        // plays already had the SoundCloud rescue.
        if (videoIdOf(link) && proxyUrl()) {
          song = await proxyFetch({ url: link }).then((s) => ({ ...s, source: 'link' })).catch(() => null);
        }
        if (!song && videoIdOf(link)) {
          const title = await youtubeTitle(link).catch(() => null);
          if (title) {
            const sc = await soundcloud(title).catch(() => null);
            if (sc && titlesMatch(title, sc.title)) song = { ...sc, source: 'SoundCloud' };
            else if (sc) cleanup(sc.file);
          }
        }
        if (!song) throw new Error(explain(e));
      }
    } else {
      song = await fetchSong(track, query, alternates);
    }
  } catch (e) {
    // Never leave "sending audio..." hanging: say what failed, in chat.
    await cardPromise;
    const err = new Error(explain(e));
    err.reported = true;
    await sock.sendMessage(jid, { text: `😕 Couldn't fetch that one: ${err.message}` }, { quoted }).catch(() => {});
    throw err;
  }
  await cardPromise;

  const title = (song.title || track?.title || query).replace(/[\\/:*?"<>|]/g, '').slice(0, 100);
  const ext = extOf(song.file);
  const mimetype = ext === 'mp3' ? 'audio/mpeg' : 'audio/mp4';
  try {
    if (!fs.existsSync(song.file) || !fs.statSync(song.file).size) throw new Error('Downloaded file went missing before sending.');
    if (!track) {
      await sock.sendMessage(jid, { text: `🎧 *${title}*${song.uploader ? `
👤 ${song.uploader}` : ''}${song.source === 'SoundCloud' ? '\n☁️ via SoundCloud' : ''}` }, { quoted });
    } else if (song.source === 'SoundCloud') {
      await sock.sendMessage(jid, { text: `☁️ *YouTube couldn't send this one, so here's the SoundCloud version instead:*\n🎧 *${title}*${song.uploader ? `
👤 ${song.uploader}` : ''}` }, { quoted });
    }
    const content = asDocument
      ? { document: { url: song.file }, mimetype, fileName: `${title}.${ext}` }
      : { audio: { url: song.file }, mimetype, fileName: `${title}.${ext}` };
    try {
      await sock.sendMessage(jid, content, { quoted });
    } catch (e) {
      // One retry as a document (different WhatsApp media path), then a
      // visible error instead of silent "sending audio..." forever.
      console.warn('audio send failed, retrying as document:', e.message);
      await sock.sendMessage(jid, { document: { url: song.file }, mimetype, fileName: `${title}.${ext}` }, { quoted });
    }
  } catch (e) {
    const err = new Error(`Audio downloaded but WhatsApp refused the send: ${String(e.message).split('\n')[0]}`);
    err.reported = true;
    await sock.sendMessage(jid, { text: `😕 ${err.message}\nTry again, or ${config.prefix}playdoc for the file version.` }, { quoted }).catch(() => {});
    throw err;
  } finally {
    cleanup(song.file);
  }
  return title;
}

/** Lyrics from lrclib.net (free, no key). */
async function lyrics(query) {
  const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`, {
    signal: AbortSignal.timeout(15_000),
    headers: { 'user-agent': `${config.botName} WhatsApp bot` },
  });
  if (!res.ok) throw new Error(`Lyrics service answered ${res.status}. Try again later.`);
  const list = await res.json();
  return (Array.isArray(list) ? list : []).find((x) => x.plainLyrics) || null;
}

module.exports = {
  search, findTrack, findTracks, fetchSong, playSong, lyrics, fmtTime, fmtViews, titlesMatch, meaningfulWords,
  // exported for smoke tests
  videoIdOf, cacheGet, cachePut, evictCache, verifyAudio, probeSeconds, proxyFetch, proxyUrl,
};
