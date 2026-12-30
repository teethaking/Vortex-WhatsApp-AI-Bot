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
 * LRU by mtime, capped by SONG_CACHE_MB (default 150MB, disk janitor also prunes).
 */
const cacheDir = () => process.env.SONG_CACHE_DIR || path.join(store.DIR, 'songcache');
const cacheCapBytes = () => (Number(process.env.SONG_CACHE_MB) || 150) * 1024 * 1024; // 150MB: free panels ~3.5GB total (v3.2.8)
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
  'mv', 'ft', 'feat', 'featuring', 'the', 'and', 'with',
]);

/** Accents/apostrophes removed so "Beyoncé" and "don't" compare cleanly. */
const normalizeText = (text) => String(text || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/['’]/g, '')
  .replace(/&/g, ' and ')
  .toLowerCase();

/** Lowercased meaningful words of a title, for comparing two titles. */
function meaningfulWords(text) {
  return new Set(
    normalizeText(text)
      .split(/[^a-z0-9]+/)
      .map((w) => (w === 'pt' ? 'part' : w))
      .filter((w) => w.length > 1 && !FILLER.has(w))
  );
}

/** Every normalized word (filler kept), for variant detection. */
const rawWords = (text) => new Set(normalizeText(text).split(/[^a-z0-9]+/).filter(Boolean));

/** Title without its "feat. X" tail: the feature is not part of the song name. */
const stripFeat = (text) => String(text || '').split(/\s+(?:ft|feat|featuring)\.?\s+/i)[0].trim();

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


/**
 * Spotify-download API rung (v3.0.8), the route Levanter/CypherX-style bots
 * actually use: search Spotify's catalogue, fetch the full track from a
 * third-party downloader API. Live check Dec 27: exact official tracks,
 * Wizkid Fever 252s and Burna Boy City Boys 153s, full mp3s verified.
 * It is an unofficial free API and can die any day, so it is one rung in
 * the chain (YouTube -> proxy -> this -> SoundCloud -> Audius), behind the
 * a strict exact-match guard (spotifyScore, v3.0.9), and SPOTIFY_DL_API
 * can point it elsewhere or blank it to disable. No key needed.
 */
const spotifyApi = () => (process.env.SPOTIFY_DL_API ?? 'https://jerrycoder.oggyapi.workers.dev').replace(/\/+$/, '');

async function spotifyDl(expected, expectedSeconds = 0) {
  const base = spotifyApi();
  if (!base) throw new Error('spotify dl api disabled');
  if (typeof expected === 'string') expected = { ...parseSong(expected), raw: expected };
  // Strict match only (spotifyScore): a confident hit or this rung is
  // skipped entirely. A second query shape is tried only when the first
  // produced nothing confident, never to widen what counts as a match.
  const seen = new Map();
  for (const q of scQueries(expected).slice(0, 2)) {
    let tracks;
    try {
      const res = await fetch(`${base}/search/spotify?q=${encodeURIComponent(q)}`, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`spotify search answered ${res.status}`);
      ({ tracks } = await res.json());
    } catch (e) {
      console.warn(`spotify search failed for "${q}": ${String(e.message).split('\n')[0]}`);
      continue;
    }
    for (const t of tracks || []) {
      const parsed = parseSong(t.trackName || '');
      const cand = {
        title: parsed.title,
        fullTitle: t.trackName || '',
        uploader: t.artist || parsed.artist || '',
        seconds: Math.round((t.durationMs || 0) / 1000),
        url: t.spotifyUrl || (t.id ? `https://open.spotify.com/track/${t.id}` : ''),
      };
      if (!cand.url || seen.has(cand.url)) continue;
      cand.score = spotifyScore(expected, cand, expectedSeconds);
      if (cand.score > -Infinity) seen.set(cand.url, cand);
    }
    if (seen.size) break;
  }
  const ranked = [...seen.values()].sort((a, b) => b.score - a.score);
  if (!ranked.length) throw new Error('No confident match on Spotify.');
  let lastErr;
  for (const cand of ranked.slice(0, 3)) {
    try {
      const dl = await fetch(`${base}/down/spotify?url=${encodeURIComponent(cand.url)}`, { signal: AbortSignal.timeout(25_000) });
      if (!dl.ok) throw new Error(`spotify download answered ${dl.status}`);
      const info = await dl.json();
      const link = info.download_link || info.result?.download_link || info.track?.download_link;
      if (!link) throw new Error('spotify api gave no download link');
      // The downloader's own metadata must name the same track we picked:
      // v3.0.8 trusted info.title/info.artist unchecked, so a mismatched
      // download would send under a wrong-song label (or worse, silently).
      if (info.title || info.artist) {
        const infoParsed = parseSong(info.title || '');
        const infoCand = {
          title: infoParsed.title || cand.title,
          fullTitle: info.title || cand.fullTitle,
          uploader: info.artist || infoParsed.artist || cand.uploader,
          seconds: cand.seconds,
        };
        if (spotifyScore(expected, infoCand, expectedSeconds) === -Infinity) {
          throw new Error(`spotify api returned "${info.artist || '?'} - ${info.title || '?'}" for "${cand.fullTitle}"`);
        }
      }
      const audio = await fetch(link, { signal: AbortSignal.timeout(90_000) });
      if (!audio.ok) throw new Error(`spotify audio answered ${audio.status}`);
      const file = tmpName('mp3');
      fs.writeFileSync(file, Buffer.from(await audio.arrayBuffer()));
      try {
        // Probe the actual audio against the picked track's duration,
        // tighter than verifyAudio's generic tolerance: metadata can lie,
        // a different song usually has a different length.
        const probed = await probeSeconds(file);
        if (!probed || Math.abs(probed - cand.seconds) > Math.max(8, cand.seconds * 0.06)) {
          throw new Error(`spotify audio is ${Math.round(probed)}s, picked track is ${cand.seconds}s`);
        }
        if (expectedSeconds > 0 && Math.abs(probed - expectedSeconds) > Math.max(45, expectedSeconds * 0.3)) {
          throw new Error(`spotify audio is ${Math.round(probed)}s, expected ~${Math.round(expectedSeconds)}s`);
        }
        return { title: cand.title, uploader: cand.uploader, file: await verifyAudio(file, cand.seconds) };
      } catch (e) { cleanup(file); throw e; }
    } catch (e) {
      lastErr = e;
      console.warn(`spotify candidate "${cand.fullTitle}" failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  throw lastErr || new Error('No confident match on Spotify.');
}

/**
 * SoundCloud fallback matching (v3.0.8). The old version searched the raw
 * YouTube title — "Wizkid - Fever (Official Video)" — and downloaded only
 * the first hit, then title-checked it. Live check Dec 27: that query's
 * first SoundCloud hit is "Lil Poppa - Oxy Fever", so the guard rejected it
 * and the whole fallback died, while the clean query "Wizkid Fever" returns
 * "Fever | WizKid" first. So: strip the packaging words, try a few query
 * shapes, score every candidate (artist+title tokens, duration closeness,
 * remix/live/cover penalties) and download the best — not just the first.
 */
const VARIANT_WORDS = [
  'remix', 'live', 'cover', 'slowed', 'reverb', 'sped', 'mashup', 'refix',
  'instrumental', 'acoustic', 'karaoke', 'tribute', 'edit', 'version',
  'nightcore', '8d', 'loop', 'preview', 'snippet', 'fast', 'refix', 'amapiano',
];

/** Variants that are never the requested recording unless asked for by name. */
const HARD_VARIANTS = [
  'cover', 'karaoke', 'sped', 'slowed', 'nightcore', 'mashup',
  'instrumental', 'tribute', 'reverb', 'boosted', 'lofi',
];

/** On Spotify the catalogue is exact, so every variant word is a hard reject. */
const SPOTIFY_VARIANTS = [...HARD_VARIANTS, 'remix', 'live', 'acoustic', 'edit', 'version', 'refix', 'amapiano', 'preview', 'snippet', 'loop', '8d'];

/** Title with packaging removed: "(Official Video)", "[Lyrics]", "HD", … */
function cleanTitle(text) {
  return String(text || '')
    .replace(/[([][^)\]]*[)\]]/g, ' ')
    .replace(/\b(official|music|lyric|lyrics|audio|video|visualizer|visualiser|hd|hq|4k|mv|full song)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split "Artist - Title" / "Title by Artist" into parts (either may be ''). */
function parseSong(text) {
  const clean = cleanTitle(text);
  const by = clean.match(/^(.+?)\s+by\s+(.+)$/i);
  if (by) return { artist: stripFeat(by[2].trim()), title: stripFeat(by[1].trim()) };
  const dash = clean.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash) return { artist: stripFeat(dash[1].trim()), title: stripFeat(dash[2].trim()) };
  return { artist: '', title: stripFeat(clean) };
}

/** Token match that also counts "heisrema" as containing "rema". */
const tokenHit = (token, words) => [...words].some((w) => w === token || (token.length >= 4 && w.includes(token)) || (w.length >= 4 && token.includes(w)));

/**
 * Score a SoundCloud candidate against the expected song. Returns -Infinity
 * for a different song: the song-title words must be in the candidate title
 * and at least 2/3 of artist+title words must appear across title+uploader.
 * Remix/live/cover/etc. variants are penalised unless the request asked for
 * them, so the plain original wins but a requested remix still can.
 */
function scoreCandidate(expected, candidate, expectedSeconds = 0) {
  const want = meaningfulWords(`${expected.artist} ${expected.title}`);
  const titleWords = meaningfulWords(expected.title);
  const candTitle = meaningfulWords(candidate.title);
  const candAll = new Set([...candTitle, ...meaningfulWords(candidate.uploader)]);
  if (!want.size || !candTitle.size) return -Infinity;
  if (titleWords.size && ![...titleWords].every((w) => tokenHit(w, candTitle))) return -Infinity;
  const shared = [...want].filter((w) => tokenHit(w, candAll)).length;
  const coverage = shared / want.size;
  if (coverage < 2 / 3) return -Infinity;
  const precision = [...candTitle].filter((w) => tokenHit(w, want)).length / candTitle.size;
  let score = coverage * 2 + precision;
  const asked = rawWords(`${expected.artist} ${expected.title} ${expected.raw || ''}`);
  const candRaw = rawWords(`${candidate.title} ${candidate.uploader || ''}`);
  // A cover/karaoke/sped/slowed version is a different recording, not a
  // worse copy of the right one (v3.0.9): reject outright unless the
  // request asked for that variant. Remix/live/acoustic only lose points,
  // because official uploads are often labelled that way.
  for (const v of HARD_VARIANTS) if (candRaw.has(v) && !asked.has(v)) return -Infinity;
  for (const v of VARIANT_WORDS) if (candRaw.has(v) && !asked.has(v)) score -= 0.8;
  if (expected.artist && tokenHit([...meaningfulWords(expected.artist)][0] || '', meaningfulWords(candidate.uploader))) score += 0.25;
  const secs = Number(candidate.seconds) || 0;
  if (expectedSeconds > 0 && secs > 0) {
    const ratio = Math.abs(secs - expectedSeconds) / expectedSeconds;
    if (ratio > 0.3) return -Infinity; // a different recording, not this track
    score += Math.max(0, 0.5 - ratio);
  }
  if (secs > config.maxSongMinutes * 60) return -Infinity;
  return score;
}

/**
 * Strict Spotify match (v3.0.9). The v3.0.8 rung reused the SoundCloud
 * scorer, whose 2/3 coverage lets a wrong artist through whenever the
 * title is long ("Calm Down" by anyone covers 2 of rema+calm+down), and
 * whose variant penalty still sends a sped-up/cover copy when it is the
 * only hit. Tee got a very wrong song live. Spotify metadata is exact, so
 * demand all of: title words equal (extra candidate words only if they are
 * the artist's name), every primary-artist word in the candidate artist,
 * no variant word unless asked, and duration close to the YouTube hit.
 * Anything less returns -Infinity and the chain falls to SoundCloud/Audius
 * instead of sending a guess.
 */
function spotifyScore(expected, candidate, expectedSeconds = 0) {
  const asked = rawWords(`${expected.title} ${expected.raw || ''}`);
  // fullTitle keeps the "(Sped Up)" tail that cleanTitle strips from title.
  const candRaw = rawWords(candidate.fullTitle || candidate.title);
  for (const v of SPOTIFY_VARIANTS) if (candRaw.has(v) && !asked.has(v)) return -Infinity;

  const titleWords = meaningfulWords(stripFeat(expected.title));
  const candTitle = meaningfulWords(stripFeat(candidate.title));
  if (!titleWords.size || !candTitle.size) return -Infinity;
  if (![...titleWords].every((w) => candTitle.has(w))) return -Infinity;
  const artistWords = meaningfulWords(expected.artist);
  const extra = [...candTitle].filter((w) => !titleWords.has(w));
  if (extra.some((w) => !artistWords.has(w))) return -Infinity;

  // Primary artist = before any feat/&/,/with/x joiner. Featured names are
  // a bonus, never a requirement: Spotify often lists only the primary.
  const primary = meaningfulWords(String(expected.artist || '').split(/\s*(?:,|&|\bfeat\.?\b|\bft\.?\b|\bwith\b|\bx\b)\s*/i)[0]);
  const candArtist = meaningfulWords(candidate.uploader);
  if (primary.size) {
    if (!candArtist.size || ![...primary].every((w) => tokenHit(w, candArtist))) return -Infinity;
  } else if (!expectedSeconds) {
    return -Infinity; // no artist and no duration to check against: too ambiguous to guess
  }

  const secs = Number(candidate.seconds) || 0;
  if (!secs || secs > config.maxSongMinutes * 60) return -Infinity;
  if (secs < 40 && !(expectedSeconds > 0 && Math.abs(secs - expectedSeconds) <= 20)) return -Infinity;
  let score = 10;
  if (expectedSeconds > 0) {
    const diff = Math.abs(secs - expectedSeconds);
    // Music videos run long (Asake Lonely At The Top: 204s video, 158s
    // song), so this only rejects a clearly different recording; exact
    // title + primary artist above is the real wrong-song guard.
    if (diff > Math.max(45, expectedSeconds * 0.3)) return -Infinity;
    score -= diff / expectedSeconds;
  }
  const featured = [...artistWords].filter((w) => !primary.has(w));
  score += featured.filter((w) => tokenHit(w, candArtist) || candRaw.has(w)).length * 0.1;
  // A featured name nobody asked for usually means a different version
  // (Essence with Justin Bieber vs the Tems original, whose durations are
  // close enough that duration alone would pick the Bieber cut).
  const featSeg = String(candidate.fullTitle || '').match(/\((?:feat\.?|ft\.?|featuring|with)\s+([^)]+)\)/i)?.[1]
    || String(candidate.fullTitle || '').match(/\s+(?:feat\.?|ft\.?|featuring)\s+(.+)$/i)?.[1] || '';
  for (const w of meaningfulWords(featSeg)) if (!artistWords.has(w) && !asked.has(w)) score -= 0.3;
  if (primary.size && primary.size === candArtist.size) score += 0.25;
  return score;
}

/** Query shapes worth trying on SoundCloud, best first, deduped. */
function scQueries(expected) {
  const out = [];
  const add = (q) => { q = cleanTitle(q).replace(/\s+by\s+/i, ' '); if (q && !out.includes(q.toLowerCase())) out.push(q); };
  if (expected.artist) add(`${expected.artist} ${expected.title}`);
  add(`${expected.title} ${expected.artist}`);
  add(expected.raw);
  return out.slice(0, 3);
}

/**
 * SoundCloud does not block datacenter IPs the way YouTube does, so it is
 * the backup source. `expected` is { artist, title, raw }; returns the best
 * matching download or throws. Tries the top few candidates, so one dead
 * or preview-only upload does not kill the fallback.
 */
async function soundcloud(expected, expectedSeconds = 0) {
  if (typeof expected === 'string') expected = { ...parseSong(expected), raw: expected };
  const seen = new Map();
  for (const q of scQueries(expected)) {
    let out;
    try {
      out = await ytdlp(
        [`scsearch20:${q}`, '--flat-playlist', '--simulate', '--print', `%(title)s${SEP}%(uploader)s${SEP}%(duration)s${SEP}%(webpage_url)s`],
        { rungTimeout: 30_000 }
      );
    } catch (e) {
      console.warn(`soundcloud search failed for "${q}": ${String(e.message).split('\n')[0]}`);
      continue;
    }
    for (const line of out.trim().split('\n').filter(Boolean)) {
      const [title, uploader, seconds, url] = line.split(SEP);
      if (!url || seen.has(url)) continue;
      const cand = { title, uploader: uploader === 'NA' ? '' : uploader, seconds: Number(seconds) || 0, url };
      cand.score = scoreCandidate(expected, cand, expectedSeconds);
      if (cand.score > -Infinity) seen.set(url, cand);
    }
    // A clean artist+title hit needs no more query shapes.
    if ([...seen.values()].some((c) => c.score >= 3)) break;
  }
  const ranked = [...seen.values()].sort((a, b) => b.score - a.score);
  if (!ranked.length) throw new Error('No matching track on SoundCloud.');
  let lastErr;
  for (const cand of ranked.slice(0, 8)) {
    try {
      const song = await audioFrom(cand.url, ['-f', 'bestaudio[format_id!*=preview]/bestaudio/best'], cand.seconds);
      if (scoreCandidate(expected, song, expectedSeconds) === -Infinity) {
        cleanup(song.file);
        throw new Error(`SoundCloud download "${song.title}" did not match.`);
      }
      return song;
    } catch (e) {
      lastErr = e;
      console.warn(`soundcloud candidate "${cand.title}" failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  throw lastErr || new Error('No matching track on SoundCloud.');
}


/**
 * Audius rung (v3.0.8): free public API, no key, full-track streams.
 * Catalogue reality (live check Dec 27): patchy and mostly unofficial
 * uploads — "wizkid fever" and "burna boy city boys" return nothing, while
 * Asake/Rema/Davido return full-length uploads that stream fine. So it sits
 * after SoundCloud as one more rescue, behind the same scoring guard, never
 * as the primary source the ChatGPT plan suggested.
 */
async function audius(expected, expectedSeconds = 0) {
  if (typeof expected === 'string') expected = { ...parseSong(expected), raw: expected };
  const q = scQueries(expected)[0];
  const res = await fetch(
    `https://discoveryprovider.audius.co/v1/tracks/search?query=${encodeURIComponent(q)}&app_name=VORTEX`,
    { signal: AbortSignal.timeout(20_000) }
  );
  if (!res.ok) throw new Error(`Audius answered ${res.status}`);
  const { data } = await res.json();
  const ranked = (data || [])
    .filter((t) => t.is_streamable !== false && t.id)
    .map((t) => ({ id: t.id, title: t.title, uploader: t.user?.name || '', seconds: t.duration || 0 }))
    .map((c) => ({ ...c, score: scoreCandidate(expected, c, expectedSeconds) }))
    .filter((c) => c.score > -Infinity)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) throw new Error('No matching track on Audius.');
  let lastErr;
  for (const cand of ranked.slice(0, 3)) {
    try {
      const stream = await fetch(
        `https://discoveryprovider.audius.co/v1/tracks/${cand.id}/stream?app_name=VORTEX`,
        { signal: AbortSignal.timeout(120_000) }
      );
      if (!stream.ok) throw new Error(`Audius stream answered ${stream.status}`);
      const file = tmpName('mp3');
      fs.writeFileSync(file, Buffer.from(await stream.arrayBuffer()));
      try {
        return { title: cand.title, uploader: cand.uploader, file: await verifyAudio(file, cand.seconds) };
      } catch (e) { cleanup(file); throw e; }
    } catch (e) {
      lastErr = e;
      console.warn(`audius candidate "${cand.title}" failed: ${String(e.message).split('\n')[0]}`);
    }
  }
  throw lastErr || new Error('No matching track on Audius.');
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
  const expectedSong = track?.title ? { ...parseSong(track.title), raw: query } : { ...parseSong(query), raw: query };
  if (!expectedSong.artist && track?.author) expectedSong.artist = cleanTitle(track.author.replace(/\b(tv|vevo|topic|official)\b/gi, ''));
  try {
    const sp = await spotifyDl(expectedSong, track?.seconds || 0);
    return { ...sp, source: 'Spotify' };
  } catch (e) {
    console.warn(`spotify fallback failed: ${String(e.message).split('\n')[0]}`);
  }
  try {
    const sc = await soundcloud(expectedSong, track?.seconds || 0);
    return { ...sc, source: 'SoundCloud' };
  } catch (e) {
    errors.push(e);
    console.warn(`soundcloud fallback failed: ${String(e.message).split('\n')[0]}`);
  }
  try {
    const au = await audius(expectedSong, track?.seconds || 0);
    return { ...au, source: 'Audius' };
  } catch (e) {
    console.warn(`audius fallback failed: ${String(e.message).split('\n')[0]}`);
    throw new Error(`Couldn't find that exact track on SoundCloud either — try ${config.prefix}yts and ${config.prefix}play with the exact link.`);
  }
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
            song = await spotifyDl({ ...parseSong(title), raw: title })
              .then((sp) => ({ ...sp, source: 'Spotify' }))
              .catch(() => null);
            if (!song) song = await soundcloud({ ...parseSong(title), raw: title })
              .then((sc) => ({ ...sc, source: 'SoundCloud' }))
              .catch(() => null);
            if (!song) {
              song = await audius({ ...parseSong(title), raw: title })
                .then((au) => ({ ...au, source: 'Audius' }))
                .catch(() => null);
            }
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
👤 ${song.uploader}` : ''}${song.source === 'SoundCloud' ? '\n☁️ via SoundCloud' : song.source === 'Audius' ? '\n🎧 via Audius' : song.source === 'Spotify' ? '\n🟢 via Spotify' : ''}` }, { quoted });
    } else if (['SoundCloud', 'Audius', 'Spotify'].includes(song.source)) {
      await sock.sendMessage(jid, { text: `☁️ *YouTube couldn't send this one, so here's the ${song.source} version instead:*\n🎧 *${title}*${song.uploader ? `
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
  cleanTitle, parseSong, scoreCandidate, spotifyScore, scQueries, soundcloud, audius, spotifyDl,
};
