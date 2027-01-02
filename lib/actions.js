const fs = require('fs');
const { pipeline } = require('stream/promises');
const { Readable, Transform } = require('stream');
const config = require('../config');
const { run, tmpName, cleanup } = require('./utils');
const { ytdlp, explain } = require('./ytdlp');

/**
 * Media actions shared by the normal commands (.dl, .play, .tts ...) and the AI assistant.
 * Every function takes (sock, jid, input, quoted) and sends the result to `jid`.
 * Inputs are validated here because the AI passes through text written by other people.
 */

const LANG_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

const outTemplate = () => tmpName('x').replace(/\.x$/, '') + '.%(ext)s';
const lastLine = (s) => s.trim().split('\n').filter(Boolean).pop() || '';
const dl = (args) => ytdlp(args).catch((e) => Promise.reject(new Error(explain(e))));

function assertUrl(url) {
  if (!/^https?:\/\/\S+$/i.test(url || '')) throw new Error('That is not a valid link.');
  return url;
}

/**
 * Optional last resort: a Cobalt instance (self-hosted; the public API needs
 * auth). Set COBALT_API_URL (and COBALT_API_KEY if it wants one) in env.
 * Returns a temp file path, or throws.
 */
async function cobaltDownload(url, audioOnly) {
  const base = (process.env.COBALT_API_URL || '').replace(/\/$/, '');
  if (!base) throw new Error('no cobalt configured');
  const res = await fetch(base, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(process.env.COBALT_API_KEY ? { authorization: `Api-Key ${process.env.COBALT_API_KEY}` } : {}),
    },
    body: JSON.stringify({ url, downloadMode: audioOnly ? 'audio' : 'auto', videoQuality: '720', audioFormat: 'mp3' }),
  });
  const data = await res.json().catch(() => ({}));
  const link = data.url || data.tunnel?.[0];
  if (!res.ok || !link) throw new Error(`Cobalt: ${data.error?.code || res.status}`);
  return fetchToFile(link, audioOnly ? 'mp3' : 'mp4', undefined, { shrink: false });
}

const isTikTok = (url) => /(?:^|\.)tiktok\.com\//i.test(String(url || ''));

/** X/Twitter status id from any x.com/twitter.com/fxtwitter/vxtwitter link. */
function xStatusId(url) {
  const m = String(url || '').match(/(?:^|[/.])(?:x|twitter|fxtwitter|vxtwitter|fixupx|fixvx)\.com\/(?:[^/?#]+\/)?status(?:es)?\/(\d+)/i);
  return m ? m[1] : null;
}
const isX = (url) => !!xStatusId(url);

const MB = 1024 * 1024;
const shrinkThreshold = () => (Number(process.env.DL_SHRINK_MB) || 20) * MB;
const shrinkTarget = () => Math.min(config.maxMb, Number(process.env.DL_TARGET_MB) || 16) * MB;
const partTarget = () => Math.min(15, Number(process.env.DL_PART_MB) || 13) * MB;
const remoteHeaders = (referer) => `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36\r\n${referer ? `Referer: ${referer}\r\n` : ''}`;

/**
 * Big remote video (seen live 2026-12-30: X status 2137972530430325218,
 * 521s, 54.2MB): storing the original hits the panel storage quota
 * (ENOSPC, host statfs can't see it), and v3.2.9's remote re-encode to
 * one ~14MB file hung 10+ min on Spaceify's weak CPU. So: stream-copy
 * split. ffmpeg seeks the remote URL (range requests, moov first) and
 * copies one <=15MB part at a time — near-zero CPU, original never
 * stored, each part sent then deleted before the next is fetched, so
 * quota only ever holds one part. Parts may overlap a keyframe at the
 * seams; that beats a 10-minute transcode. Returns the part count, or
 * 0 when the source codecs aren't WhatsApp-safe copy material (caller
 * falls back to the ultrafast shrink). onPart(file, index) is awaited
 * per part; the file is deleted right after it returns.
 */
async function splitRemoteVideo(link, referer, durationSec, declaredBytes, onPart) {
  const headers = remoteHeaders(referer);
  let dur = Number(durationSec) || 0;
  try {
    const out = await run('ffprobe', ['-v', 'error', '-headers', headers, '-rw_timeout', '30000000',
      '-show_streams', '-show_format', '-of', 'json', link], { timeout: 60_000 });
    const probe = JSON.parse(out);
    const v = (probe.streams || []).find((s) => s.codec_type === 'video');
    const a = (probe.streams || []).find((s) => s.codec_type === 'audio');
    if (!v || v.codec_name !== 'h264' || !/^(yuvj?420p)$/.test(v.pix_fmt || '') || (a && a.codec_name !== 'aac')) return 0;
    if (!dur) dur = Number(probe.format?.duration) || 0;
    if (!declaredBytes) declaredBytes = Number(probe.format?.size) || 0;
  } catch { /* probe failed: try the copy anyway if we know the duration */ }
  if (!dur || !declaredBytes) return 0;
  // 0.85 safety factor: bitrate spikes must still land each part <=15MB.
  // No minimum part length and no duration rejection (seen live
  // 2026-12-30: a 228s 4K X video, 618MB from vxtwitter's only/highest
  // variant, hit the old 20s floor -> 12 ranges -> "too long" for a
  // 3-minute video). Size decides: copy-parts when <=10 of them cover
  // the file, otherwise return 0 and the caller shrinks in parts.
  const partSec = Math.max(5, Math.floor((dur * partTarget() * 0.85) / declaredBytes));
  const ranges = [];
  for (let start = 0; start < dur - 1; start += partSec) ranges.push([start, Math.min(partSec, dur - start)]);
  if (!ranges.length || ranges.length > 10) return 0;
  console.warn(`splitting big remote video into ${ranges.length} stream-copy parts (${Math.round(dur)}s, ${(declaredBytes / MB).toFixed(1)}MB, ~${partSec}s each)`);
  let sent = 0;
  while (ranges.length) {
    const [start, len] = ranges.shift();
    const out = tmpName('mp4');
    try {
      await run('ffmpeg', ['-y', '-headers', headers, '-rw_timeout', '30000000',
        '-ss', String(start), '-t', String(len), '-i', link,
        '-map', '0', '-c', 'copy', '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart', out], { timeout: 180_000 });
    } catch (e) {
      cleanup(out);
      if (e.killed || e.signal) { const err = new Error('That download stalled and was stopped. Try again.'); err.partsSent = sent; throw err; }
      e.partsSent = sent;
      throw e;
    }
    const size = fs.existsSync(out) ? fs.statSync(out).size : 0;
    if (!size) { cleanup(out); continue; } // seek past the real end
    if (size > 15 * MB && len > 10) { // bitrate spike: halve this range, retry as two parts
      cleanup(out);
      if (!sent && ranges.length + 2 > 10) return 0; // caller shrinks in parts instead
      ranges.unshift([start + len / 2, len / 2]);
      ranges.unshift([start, len / 2]);
      continue;
    }
    try {
      await onPart(out, sent + 1);
      sent++;
    } catch (e) {
      e.partsSent = sent;
      throw e;
    } finally {
      cleanup(out);
    }
  }
  if (!sent) return 0;
  return sent;
}

/**
 * Fallback when stream-copy parts can't work (unsafe codecs, or a caller
 * that needs one file): ultrafast low-res re-encode from the remote URL,
 * hard timeout so a weak host fails clean instead of hanging.
 */
async function shrinkRemoteVideo(link, referer, durationSec) {
  const out = tmpName('mp4');
  const target = shrinkTarget() * 0.88; // x264 overshoots b:v on long clips (16.4MB at 0.96 in test)
  const dur = Number(durationSec) || 0;
  const audioK = dur > 420 ? 48 : 64;
  const totalK = dur > 0 ? Math.floor((target * 8) / dur / 1000) : 900;
  const videoK = Math.max(90, totalK - audioK);
  console.warn(`shrinking big remote video to ~${Math.round(target / MB)}MB (${dur ? `${Math.round(dur)}s, ` : ''}video ${videoK}k) instead of storing the original`);
  try {
    await run('ffmpeg', [
      '-y', '-skip_loop_filter', 'all', '-headers', remoteHeaders(referer), '-rw_timeout', '30000000', '-i', link,
      '-vf', "scale='trunc(min(iw,480*iw/max(iw,ih))/2)*2':'trunc(min(ih,480*ih/max(iw,ih))/2)*2':flags=fast_bilinear,fps=24",
      '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
      '-b:v', `${videoK}k`, '-maxrate', `${videoK}k`, '-bufsize', `${videoK * 2}k`,
      '-c:a', 'aac', '-b:a', `${audioK}k`, '-ac', '2',
      '-movflags', '+faststart', out,
    ], { timeout: Math.min(15 * 60_000, Math.max(180_000, Math.round(dur * 3000))) });
    if (!fs.existsSync(out) || !fs.statSync(out).size) throw new Error('shrink produced empty file');
    if (fs.statSync(out).size > config.maxMb * MB) throw new Error('That file is too big to send.');
    return out;
  } catch (e) {
    cleanup(out);
    if (e.killed || e.signal) throw new Error('That video is too long to process here. Try .audio for just the sound.');
    throw e;
  }
}

/**
 * Huge-bitrate source where copy-parts would exceed the sane cap
 * (e.g. 618MB/228s 4K = 42 copy parts): shrink in progressive parts
 * instead of rejecting. Each ~45-60s chunk is seeked remotely
 * (range requests, original never stored), transcoded ultrafast to
 * 480p, sent, deleted — the user sees part 1 land while the rest
 * cook, and quota only holds one small part. <=10 parts, any length.
 */
async function shrinkPartsRemoteVideo(link, referer, durationSec, onPart) {
  let dur = Number(durationSec) || 0;
  if (!dur) {
    try {
      const out = await run('ffprobe', ['-v', 'error', '-headers', remoteHeaders(referer), '-rw_timeout', '30000000',
        '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', link], { timeout: 60_000 });
      dur = parseFloat(out) || 0;
    } catch { /* fall through to single shrink */ }
  }
  if (!dur) return 0;
  const parts = Math.min(10, Math.max(1, Math.ceil(dur / 60)));
  const chunkSec = Math.ceil(dur / parts);
  console.warn(`shrinking big remote video in ${parts} progressive parts (${Math.round(dur)}s, ~${chunkSec}s each)`);
  let sent = 0;
  for (let start = 0; start < dur - 1; start += chunkSec) {
    const len = Math.min(chunkSec, dur - start);
    const out = tmpName('mp4');
    try {
      await run('ffmpeg', [
        '-y', '-skip_loop_filter', 'all', '-headers', remoteHeaders(referer), '-rw_timeout', '30000000',
        '-ss', String(start), '-t', String(len), '-i', link,
        '-vf', "scale='trunc(min(iw,480*iw/max(iw,ih))/2)*2':'trunc(min(ih,480*ih/max(iw,ih))/2)*2':flags=fast_bilinear,fps=24",
        '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        '-b:v', '800k', '-maxrate', '800k', '-bufsize', '1600k',
        '-c:a', 'aac', '-b:a', '64k', '-ac', '2',
        '-movflags', '+faststart', out,
      ], { timeout: 6 * 60_000 });
      if (!fs.existsSync(out) || !fs.statSync(out).size) { cleanup(out); continue; }
      await onPart(out, sent + 1);
      sent++;
    } catch (e) {
      if (e.killed || e.signal) {
        const err = new Error('That download stalled and was stopped. Try again.');
        err.partsSent = sent;
        throw err;
      }
      e.partsSent = sent;
      throw e;
    } finally {
      cleanup(out);
    }
  }
  return sent;
}

/** Big video: parts when the caller can send them, else one shrunk file. */
async function bigRemoteVideo(link, referer, opts, declaredBytes) {
  if (opts.onPart) {
    const sent = await splitRemoteVideo(link, referer, opts.durationSec, declaredBytes, opts.onPart);
    if (sent) return null; // parts already sent by the callback
    const shrunk = await shrinkPartsRemoteVideo(link, referer, opts.durationSec, opts.onPart);
    if (shrunk) return null;
  }
  return shrinkRemoteVideo(link, referer, opts.durationSec);
}

/**
 * Stream a remote media file to tmp (never buffer it whole in RAM).
 * Videos over the shrink threshold are transcoded from the remote URL
 * to a WhatsApp-sized copy without storing the original (quota, above).
 * opts: { durationSec, shrink=false to disable }.
 */
async function fetchToFile(link, ext, referer, opts = {}) {
  const ua = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', ...(referer ? { referer } : {}) };
  if (opts.audioOnly) {
    const out = tmpName('mp3');
    const headers = `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36\r\n${referer ? `Referer: ${referer}\r\n` : ''}`;
    try {
      await run('ffmpeg', ['-y', '-headers', headers, '-i', link, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', out], { timeout: 10 * 60_000 });
      if (!fs.existsSync(out) || !fs.statSync(out).size) throw new Error('audio extract empty');
      return out;
    } catch (e) { cleanup(out); throw e; }
  }
  const canShrink = opts.shrink !== false && ext === 'mp4';
  if (canShrink) {
    // HEAD first so a huge original is never downloaded just to shrink it.
    try {
      const head = await fetch(link, { method: 'HEAD', signal: AbortSignal.timeout(10_000), headers: ua });
      const declared = Number(head.headers.get('content-length')) || 0;
      if (head.ok && declared > shrinkThreshold()) return bigRemoteVideo(link, referer, opts, declared);
    } catch (e) {
      if (e?.code === 'ENOSPC' || /no space/i.test(e.message)) throw e;
      /* HEAD unsupported: fall through to streamed GET with cap below */
    }
  }
  // Stall guard: a CDN that stops sending bytes mid-file must fail in
  // ~30s (clean error, next fallback), not hang "Downloading..." for the
  // full 3-minute cap (seen live 2027-01-01 on a TikTok .dl, ping 2.8s).
  const ctrl = new AbortController();
  let stallTimer;
  const armStall = () => {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => ctrl.abort(new Error('__stalled__')), 30_000);
  };
  const overallTimer = setTimeout(() => ctrl.abort(new Error('__stalled__')), 180_000);
  armStall();
  let fileRes;
  try {
    fileRes = await fetch(link, { signal: ctrl.signal, headers: ua });
  } catch (e) {
    clearTimeout(stallTimer); clearTimeout(overallTimer);
    if (e.message === '__stalled__' || e.name === 'AbortError') throw new Error('That download stalled and was stopped. Try again.');
    throw e;
  }
  const clearTimers = () => { clearTimeout(stallTimer); clearTimeout(overallTimer); };
  if (!fileRes.ok) { clearTimers(); throw new Error(`media file answered ${fileRes.status}`); }
  const declared = Number(fileRes.headers.get('content-length')) || 0;
  if (canShrink && declared > shrinkThreshold()) {
    clearTimers();
    try { await fileRes.body?.cancel(); } catch { /* ignore */ }
    return bigRemoteVideo(link, referer, opts, declared);
  }
  if (declared > config.maxMb * MB) { clearTimers(); throw new Error('That file is too big to send.'); }
  const file = tmpName(ext);
  let seen = 0;
  const cap = canShrink ? shrinkThreshold() : config.maxMb * MB;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      armStall(); // bytes still flowing: push the stall deadline out
      seen += chunk.length;
      if (seen > cap) cb(new Error('__over_cap__'));
      else cb(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(fileRes.body), counter, fs.createWriteStream(file));
  } catch (e) {
    cleanup(file);
    if (e.message === '__over_cap__' && canShrink) { clearTimers(); return bigRemoteVideo(link, referer, opts, 0); }
    if (e.message === '__over_cap__') throw new Error('That file is too big to send.');
    if (e.message === '__stalled__' || e.name === 'AbortError' || /aborted/i.test(e.message)) throw new Error('That download stalled and was stopped. Try again.');
    throw e;
  } finally {
    clearTimers();
  }
  if (!seen) { cleanup(file); throw new Error('That file is too big to send.'); }
  return file;
}

/**
 * X/Twitter via the public embed APIs (vxtwitter, then fxtwitter).
 * yt-dlp's twitter extractor needs a logged-in session for age-restricted
 * posts and false-reports "No video could be found in this tweet" on
 * perfectly public videos (seen live 2026-12-30 on status
 * 2135466247311757786, which vxtwitter serves fine; fxtwitter 404s that
 * one but serves normal posts with bitrate variants). fxtwitter goes
 * first because its variants let us pick a right-sized file (vxtwitter
 * only hands the highest variant — a 228s 4K post came back 618MB,
 * seen live 2026-12-30); sensitive posts 404 on fxtwitter and fall
 * through to vxtwitter + split/shrink-parts. yt-dlp fallback, cobalt
 * last. No cookies, no login. Returns a temp file path, or throws.
 */
async function xDownload(url, opts = {}) {
  const id = xStatusId(url);
  if (!id) throw new Error('not an X status link');
  const ua = { 'user-agent': 'Mozilla/5.0 (compatible; VortexBot/1.0)' };
  // fxtwitter: formats[] has mp4 variants by bitrate; pick the best one
  // whose estimated size (bitrate x duration) fits the send limit.
  try {
    const res = await fetch(`https://api.fxtwitter.com/status/${id}`, { signal: AbortSignal.timeout(20_000), headers: ua });
    const data = await res.json().catch(() => ({}));
    const tweet = data.tweet || data.status;
    const videos = tweet?.media?.videos || [];
    for (const v of videos) {
      const mp4s = (v.formats || v.variants || [])
        .filter((f) => /\.mp4(\?|$)/i.test(f.url || ''))
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
      const dur = v.duration || 0;
      const fit = mp4s.find((f) => f.bitrate && dur && (f.bitrate * dur) / 8 <= shrinkThreshold()) || mp4s[mp4s.length - 1]; // best variant that fits without shrinking, else smallest (fetchToFile shrinks it from the URL)
      const link = fit?.url || (/\.mp4(\?|$)/i.test(v.url || '') ? v.url : null);
      if (link) return await fetchToFile(link, 'mp4', 'https://x.com/', { durationSec: dur, shrink: opts.shrink, audioOnly: opts.audioOnly, onPart: opts.onPart });
    }
    const photo = (tweet?.media?.photos || [])[0];
    if (photo?.url) return await fetchToFile(photo.url, 'jpg', 'https://x.com/');
    throw new Error('fxtwitter: no media in response');
  } catch (e) {
    if (e.partsSent || /too big|too long/i.test(e.message) || e?.code === 'ENOSPC' || /no space/i.test(e.message)) throw e;
    console.warn(`fxtwitter failed, trying vxtwitter: ${String(e.message).split('\n')[0]}`);
  }
  // vxtwitter: media_extended carries direct video.twimg.com mp4s
  // (highest variant only; big ones split/shrink in parts downstream).
  const res = await fetch(`https://api.vxtwitter.com/Twitter/status/${id}`, { signal: AbortSignal.timeout(20_000), headers: ua });
  const data = await res.json().catch(() => ({}));
  const media = Array.isArray(data.media_extended) ? data.media_extended : [];
  const video = media.find((m) => (m.type === 'video' || m.type === 'gif') && /\.mp4(\?|$)/i.test(m.url || ''));
  if (video) return await fetchToFile(video.url, 'mp4', 'https://x.com/', { durationSec: (video.duration_millis || 0) / 1000, shrink: opts.shrink, audioOnly: opts.audioOnly, onPart: opts.onPart });
  const image = media.find((m) => m.type === 'image' && m.url);
  if (image) return await fetchToFile(image.url, 'jpg', 'https://x.com/');
  throw new Error('vxtwitter: no media in response');
}

/**
 * X audio: ffmpeg extracts mp3 straight from the remote video URL, so a
 * long video's original is never stored (panel quota, see shrink above).
 */
async function xAudioDownload(url) {
  const file = await xDownload(url, { audioOnly: true });
  if (/\.jpe?g$/i.test(file)) { cleanup(file); throw new Error('That post has no video/audio, just a photo.'); }
  return file;
}

/**
 * Adult-site links (xvideos and its country domains). The ONLY adult
 * download path is .xv (plugins/download.js -> lib/xv.js): enabled by
 * default (.xv on|off switch; XV_ENABLED=false hard-off), owner/sudo,
 * private chat only,
 * content-filtered. Every generic path
 * here (.dl/.audio fallthrough, sticker-from-link, Riri actions — which
 * have no private-chat guarantee) refuses adult hosts silently, so
 * there is no bypass around the .xv gate.
 */
const isXvid = (url) => /(?:^|[/.])xvideos\.[a-z]+\//i.test(String(url || ''));
function assertXvidAllowed(url) {
  if (!isXvid(url)) return;
  const e = new Error('adult downloads only via .xv (owner/sudo, private chat)');
  e.silent = true;
  throw e;
}

/**
 * TikTok via the tikwm API (no key; TIKWM_API_URL repoints, "off" disables).
 * yt-dlp's TikTok extractor currently false-reports live videos as
 * "Video not available, status code 10231" even on the latest release
 * (verified 2026-12-27 on video 7714773635268939016, which tikwm serves
 * fine), so tikwm goes first for TikTok and yt-dlp is the fallback.
 * Returns a temp file path, or throws.
 */
async function tikwmDownload(url, audioOnly, opts = {}) {
  const base = (process.env.TIKWM_API_URL || 'https://www.tikwm.com/api/').replace(/\/?$/, '/');
  if (/^off$/i.test(process.env.TIKWM_API_URL || '')) throw new Error('tikwm disabled');
  // tikwm free tier is 1 request/second: one retry after a short wait
  // beats falling through to yt-dlp's slow TikTok rungs.
  let data;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${base}?url=${encodeURIComponent(url)}&hd=1`, {
      signal: AbortSignal.timeout(20_000),
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
    });
    data = await res.json().catch(() => ({}));
    if (res.ok && data.code === 0 && data.data) break;
    if (!/limit|too many|429/i.test(String(data.msg || res.status)) || attempt) {
      throw new Error(`tikwm: ${data.msg || res.status}`);
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  const d = data.data;
  // play BEFORE hdplay: hdplay is routinely HEVC 1080p60 at 2x the bytes
  // (seen live 2027-01-01, vt.tiktok.com/YSJDd4XUe4: hdplay HEVC
  // 1080x1920/60fps 16.6MB vs play h264 720x1280 7.9MB). WhatsApp can't
  // play HEVC, so hdplay forced a multi-minute transcode on a weak host
  // and .dl looked hung; play is h264 and sends untouched. hdplay stays
  // as the fallback candidate if play's CDN link stalls/fails.
  const candidates = audioOnly
    ? [d.music || d.music_info?.play]
    : [d.play, d.hdplay, ...(Array.isArray(d.images) ? [d.images[0]] : [])];
  const links = [...new Set(candidates.filter(Boolean))];
  if (!links.length) throw new Error('tikwm: no media in response');
  const isImage = !audioOnly && !d.play && !d.hdplay && Array.isArray(d.images) && d.images.length;
  let lastErr;
  for (const link of links) {
    try {
      return await fetchToFile(link, audioOnly ? 'mp3' : isImage ? 'jpg' : 'mp4', 'https://www.tiktok.com/', { durationSec: d.duration || 0, shrink: !audioOnly, onPart: opts.onPart });
    } catch (e) {
      if (e.partsSent || e?.code === 'ENOSPC' || /no space/i.test(e.message)) throw e;
      lastErr = e;
      console.warn(`tikwm candidate failed, trying next: ${String(e.message).split('\n')[0]}`);
    }
  }
  throw lastErr;
}

/**
 * TikTok: tikwm first, then yt-dlp. X: vxtwitter/fxtwitter first, then
 * yt-dlp. Everything else: yt-dlp first (with its own fallback chain).
 * Cobalt last if configured. Returns a temp file.
 */
async function fetchMediaFile(args, url, audioOnly, opts = {}) {
  if (isX(url)) {
    try {
      return audioOnly ? await xAudioDownload(url) : await xDownload(url, opts);
    } catch (e) {
      if (e.partsSent || /too big|too long|just a photo/i.test(e.message) || e?.code === 'ENOSPC' || /no space/i.test(e.message)) throw e; // yt-dlp would store an even bigger original / duplicate sent parts
      console.warn(`x embed apis failed, trying yt-dlp: ${String(e.message).split('\n')[0]}`);
    }
  }
  if (isTikTok(url)) {
    try {
      return await tikwmDownload(url, audioOnly, opts);
    } catch (e) {
      if (e.partsSent) throw e; // parts already sent: yt-dlp would duplicate them
      console.warn(`tikwm failed, trying yt-dlp: ${String(e.message).split('\n')[0]}`);
    }
  }
  try {
    const file = lastLine(await dl(args));
    if (file && fs.existsSync(file)) return file;
    throw new Error('Nothing was downloaded.');
  } catch (e) {
    try {
      return await cobaltDownload(url, audioOnly);
    } catch {
      throw e; // keep yt-dlp's clearer (already cleaned) error
    }
  }
}

/**
 * WhatsApp-safe video check. An .mp4 extension proves nothing: TikTok and
 * YouTube happily serve HEVC/AV1 inside an mp4 container, and WhatsApp on
 * most Android phones cannot decode those — the video lands as a blurred
 * thumbnail that "no play" (seen live 2026-12-28, 876KB TikTok download).
 * Safe = mp4 container + h264 + yuv420p + aac (or no audio) + moov up front.
 * Returns 'safe', 'remux' (codecs fine, moov at the back), or 'transcode'.
 */
function videoSafety(probe, moovFirst) {
  const streams = probe?.streams || [];
  const v = streams.find((s) => s.codec_type === 'video');
  const a = streams.find((s) => s.codec_type === 'audio');
  if (!v) return 'transcode';
  const containerOk = /mp4|mov/.test(probe?.format?.format_name || '');
  const videoOk = v.codec_name === 'h264' && /^(yuvj?420p)$/.test(v.pix_fmt || '');
  const audioOk = !a || a.codec_name === 'aac';
  if (!containerOk || !videoOk || !audioOk) return 'transcode';
  return moovFirst ? 'safe' : 'remux';
}

/** Is the moov box before mdat (faststart)? Scan top-level mp4 boxes. */
function moovIsFirst(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const head = Buffer.alloc(16);
      let pos = 0;
      for (let i = 0; i < 64; i++) {
        if (fs.readSync(fd, head, 0, 16, pos) < 8) return false;
        let size = head.readUInt32BE(0);
        const type = head.toString('ascii', 4, 8);
        if (type === 'moov') return true;
        if (type === 'mdat') return false;
        if (size === 1) size = Number(head.readBigUInt64BE(8));
        if (size < 8) return false;
        pos += size;
      }
      return false;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * Probe a downloaded video and make it WhatsApp-playable. Safe mp4s pass
 * through untouched (fast path); moov-at-back files get a stream-copy
 * remux; HEVC/AV1/VP9/webm/mkv/10-bit/opus-audio files get one transcode
 * to h264+aac+yuv420p+faststart. If ffmpeg/ffprobe are missing or the fix
 * fails, the original is sent as before — never worse than today.
 * Returns the path to send (may differ from input; caller cleans up both).
 */
async function ensureWhatsAppVideo(file) {
  let probe;
  try {
    const out = await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], { timeout: 30_000 });
    probe = JSON.parse(out);
  } catch {
    return file; // no ffprobe: send as-is rather than block the download
  }
  const verdict = videoSafety(probe, moovIsFirst(file));
  if (verdict === 'safe') return file;
  const out = tmpName('mp4');
  try {
    if (verdict === 'remux') {
      await run('ffmpeg', ['-y', '-i', file, '-c', 'copy', '-movflags', '+faststart', out], { timeout: 120_000 });
    } else {
      const v = (probe.streams || []).find((s) => s.codec_type === 'video') || {};
      console.warn(`transcoding unplayable video for whatsapp: ${v.codec_name || '?'}/${v.pix_fmt || '?'} in ${probe.format?.format_name || '?'}`);
      // Cap the long side at 1280 (WhatsApp recompresses past that anyway),
      // force even dims, ultrafast + skip loop filter: a 1080p60 HEVC clip
      // at veryfast/1920 cooked for minutes on a 50%-CPU host and .dl
      // looked hung (seen live 2027-01-01). Fast and playable beats sharp
      // and stuck; hard 4-minute cap, then the original is sent as before.
      const scale = "scale='trunc(min(iw,1280*iw/max(iw,ih))/2)*2':'trunc(min(ih,1280*ih/max(iw,ih))/2)*2':flags=fast_bilinear,fps=30";
      await run('ffmpeg', [
        '-y', '-skip_loop_filter', 'all', '-i', file,
        '-vf', scale,
        '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
        '-movflags', '+faststart', out,
      ], { timeout: 4 * 60_000 });
    }
    if (!fs.existsSync(out) || !fs.statSync(out).size) throw new Error('empty output');
    // Transcode can grow a tiny HEVC clip; if it busts the limit, one
    // smaller pass at 720p/crf28 before giving up.
    if (fs.statSync(out).size > config.maxMb * 1024 * 1024) {
      const small = tmpName('mp4');
      try {
        await run('ffmpeg', [
          '-y', '-skip_loop_filter', 'all', '-i', file,
          '-vf', "scale='trunc(min(iw,960*iw/max(iw,ih))/2)*2':'trunc(min(ih,960*ih/max(iw,ih))/2)*2':flags=fast_bilinear,fps=30",
          '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
          '-c:a', 'aac', '-b:a', '96k', '-ac', '2',
          '-movflags', '+faststart', small,
        ], { timeout: 4 * 60_000 });
        if (fs.existsSync(small) && fs.statSync(small).size) {
          cleanup(out);
          return small;
        }
      } catch { /* keep first output; size check downstream reports it */ }
      cleanup(small);
    }
    return out;
  } catch (e) {
    console.warn(`whatsapp video fix failed, sending original: ${String(e.message).split('\n')[0]}`);
    cleanup(out);
    return file;
  }
}

async function downloadVideo(sock, jid, url, quoted) {
  assertUrl(url);
  assertXvidAllowed(url);
  const maxMb = config.maxMb;
  // Prefer avc1 (h264) up front so most downloads skip the transcode;
  // ext=mp4 alone still allows HEVC/AV1-in-mp4, which WhatsApp can't play.
  const format = isXvid(url)
    ? `b[ext=mp4][height<=720][filesize<${maxMb}M]/b[ext=mp4][height<=720]/b[height<=480]/b[ext=mp4]/b`
    : `bv*[filesize<${maxMb}M][vcodec^=avc1]+ba[ext=m4a]/bv*[filesize<${maxMb}M][ext=mp4]+ba[ext=m4a]/b[filesize<${maxMb}M][ext=mp4]/bv*+ba/b`;
  // Big remote videos arrive as stream-copy parts (see splitRemoteVideo):
  // send each bare with just a part label, file deleted by the splitter
  // right after, so a weak/quota'd host never holds the whole original.
  const onPart = async (partFile, index) => {
    const sendFile = await ensureWhatsAppVideo(partFile);
    try {
      const size = fs.statSync(sendFile).size / 1024 / 1024;
      if (size > maxMb) throw new Error(`File is ${size.toFixed(0)}MB, over the ${maxMb}MB limit.`);
      await sock.sendMessage(jid, { video: { url: sendFile }, mimetype: 'video/mp4', caption: `part ${index}` }, { quoted });
    } finally {
      if (sendFile !== partFile) cleanup(sendFile);
    }
  };
  const file = await fetchMediaFile([
    '-f', format,
    '--merge-output-format', 'mp4',
    '--max-filesize', `${maxMb}M`,
    '--print', 'after_move:filepath',
    '-o', outTemplate(),
    url,
  ], url, false, { onPart });
  if (!file) return; // big video already sent in parts
  let sendFile = file;
  try {
    if (!/\.jpe?g$/i.test(file)) sendFile = await ensureWhatsAppVideo(file);
    const size = fs.statSync(sendFile).size / 1024 / 1024;
    if (size > maxMb) throw new Error(`File is ${size.toFixed(0)}MB, over the ${maxMb}MB limit.`);
    if (/\.jpe?g$/i.test(file)) { // TikTok photo post via tikwm
      await sock.sendMessage(jid, { image: { url: file } }, { quoted }); // discreet: no bot-branded caption
    } else {
      await sock.sendMessage(jid, { video: { url: sendFile }, mimetype: 'video/mp4' }, { quoted }); // discreet: no bot-branded caption
    }
  } finally {
    cleanup(file, ...(sendFile !== file ? [sendFile] : []));
  }
}

async function downloadAudio(sock, jid, url, quoted) {
  assertUrl(url);
  assertXvidAllowed(url);
  const file = await fetchMediaFile([
    '-x', '--audio-format', 'mp3', '--audio-quality', '0',
    '--max-filesize', `${config.maxMb}M`,
    '--print', 'after_move:filepath',
    '-o', outTemplate(),
    url,
  ], url, true);
  try {
    await sock.sendMessage(jid, { audio: { url: file }, mimetype: 'audio/mpeg' }, { quoted });
  } finally {
    cleanup(file);
  }
}

/**
 * Download a video from a link (YouTube, TikTok, Instagram, direct mp4...) into a Buffer,
 * for commands that work on the file instead of sending it (.s / .s+a from a link).
 * Returns { buf, seconds }. Rejects before downloading when the video is longer than maxSeconds.
 */
async function downloadVideoBuffer(url, maxSeconds) {
  assertUrl(url);
  assertXvidAllowed(url);
  if (isX(url)) {
    try {
      const file = await xDownload(url);
      try {
        if (/\.jpe?g$/i.test(file)) throw new Error('That post has no video, just a photo.');
        const buf = fs.readFileSync(file);
        let seconds = 0;
        try {
          const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]);
          seconds = parseFloat(out) || 0;
        } catch { /* no ffprobe */ }
        if (maxSeconds && seconds > maxSeconds) {
          throw new Error(`That video is ${Math.round(seconds)}s long. Keep it under ${maxSeconds} seconds.`);
        }
        return { buf, seconds };
      } finally {
        cleanup(file);
      }
    } catch (e) {
      if (/seconds long|just a photo|too big/i.test(e.message)) throw e;
      console.warn(`x buffer failed, trying yt-dlp: ${String(e.message).split('\n')[0]}`);
    }
  }
  if (isTikTok(url)) {
    // yt-dlp false-reports live TikToks as unavailable (status 10231);
    // tikwm serves them, so sticker-from-link uses it first too.
    try {
      const file = await tikwmDownload(url, false);
      try {
        const buf = fs.readFileSync(file);
        let seconds = 0;
        try {
          const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]);
          seconds = parseFloat(out) || 0;
        } catch { /* photo post or no ffprobe */ }
        if (maxSeconds && seconds > maxSeconds) {
          throw new Error(`That video is ${Math.round(seconds)}s long. Keep it under ${maxSeconds} seconds.`);
        }
        return { buf, seconds };
      } finally {
        cleanup(file);
      }
    } catch (e) {
      if (/seconds long/.test(e.message)) throw e;
      console.warn(`tikwm buffer failed, trying yt-dlp: ${String(e.message).split('\n')[0]}`);
    }
  }
  // Quick duration check first (no download) so a long video is rejected fast.
  let seconds = null;
  try {
    const out = await dl(['--skip-download', '--print', 'duration', url]);
    const v = parseFloat(String(out).trim());
    if (Number.isFinite(v)) seconds = v;
  } catch {
    /* some links give no duration up front; check the file after downloading */
  }
  if (seconds !== null && maxSeconds && seconds > maxSeconds) {
    throw new Error(`That video is ${Math.round(seconds)}s long. Keep it under ${maxSeconds} seconds.`);
  }
  const maxMb = config.maxMb;
  const stdout = await dl([
    '-f', `bv*[filesize<${maxMb}M][ext=mp4]+ba[ext=m4a]/b[filesize<${maxMb}M][ext=mp4]/bv*+ba/b`,
    '--merge-output-format', 'mp4',
    '--max-filesize', `${maxMb}M`,
    '--print', 'after_move:filepath',
    '-o', outTemplate(),
    url,
  ]);
  const file = lastLine(stdout);
  if (!file || !fs.existsSync(file)) throw new Error('Nothing was downloaded.');
  try {
    const buf = fs.readFileSync(file);
    if (seconds === null) {
      try {
        const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', file]);
        seconds = parseFloat(out) || 0;
      } catch {
        seconds = 0;
      }
    }
    if (maxSeconds && seconds > maxSeconds) {
      throw new Error(`That video is ${Math.round(seconds)}s long. Keep it under ${maxSeconds} seconds.`);
    }
    return { buf, seconds: seconds || 0 };
  } finally {
    cleanup(file);
  }
}

/** Download a direct image link (jpg/png/webp/gif) into a Buffer, for .s from a link. */
async function downloadImageBuffer(url) {
  assertUrl(url);
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' } });
  if (!res.ok) throw new Error(`That image link answered ${res.status}.`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('That image link is empty.');
  return buf;
}

/** Search for a song, send it as audio, return its title. */
const playSong = (...args) => require('./music').playSong(...args);

/** Text to speech, sent as a WhatsApp voice note. */
async function tts(sock, jid, text, lang, quoted) {
  text = String(text || '').trim().slice(0, 600);
  if (!text) throw new Error('Nothing to say.');
  lang = LANG_RE.test(lang || '') ? lang : config.ttsLang;

  // Direct fetch (google-tts-api sets a Host header that breaks behind proxies).
  // Google TTS caps each request at ~200 chars, so chunk on punctuation/words.
  const chunks = [];
  let rest = text;
  while (rest.length > 190) {
    let cut = Math.max(rest.lastIndexOf('. ', 190), rest.lastIndexOf(', ', 190), rest.lastIndexOf(' ', 190));
    if (cut < 40) cut = 190;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  const bufs = [];
  for (const chunk of chunks) {
    const res = await fetch(
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(chunk)}`,
      { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) }
    );
    if (!res.ok) throw new Error(`TTS service answered ${res.status}`);
    bufs.push(Buffer.from(await res.arrayBuffer()));
  }
  const mp3 = Buffer.concat(bufs);

  const inFile = tmpName('mp3');
  const outFile = tmpName('ogg');
  fs.writeFileSync(inFile, mp3);
  try {
    try {
      // WhatsApp voice notes want ogg/opus
      await run('ffmpeg', ['-y', '-i', inFile, '-c:a', 'libopus', '-b:a', '48k', outFile]);
      await sock.sendMessage(jid, { audio: { url: outFile }, mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted });
    } catch (e) {
      // no ffmpeg/opus: send the mp3 as a normal audio message
      await sock.sendMessage(jid, { audio: mp3, mimetype: 'audio/mpeg' }, { quoted });
    }
  } finally {
    cleanup(inFile, outFile);
  }
}

/** Entry point used by the AI and by approved requests. Returns a short result string. */
async function runAction(sock, jid, tool, input, quoted) {
  switch (tool) {
    case 'play_song': {
      const title = await playSong(sock, jid, input.query, quoted);
      return `Sent "${title}" as audio.`;
    }
    case 'download_video':
      await downloadVideo(sock, jid, input.url, quoted);
      return 'Video sent.';
    case 'download_audio':
      await downloadAudio(sock, jid, input.url, quoted);
      return 'Audio sent.';
    case 'text_to_speech':
      await tts(sock, jid, input.text, input.lang, quoted);
      return 'Voice note sent.';
    default:
      throw new Error('Unknown action.');
  }
}

/** Short human description of a request, for the owner's approval message. */
function describe(tool, input) {
  switch (tool) {
    case 'play_song': return `play a song: "${String(input.query || '').slice(0, 100)}"`;
    case 'download_video': return `download a video: ${String(input.url || '').slice(0, 150)}`;
    case 'download_audio': return `download audio: ${String(input.url || '').slice(0, 150)}`;
    case 'text_to_speech': return `voice note saying: "${String(input.text || '').slice(0, 100)}"`;
    default: return tool;
  }
}

module.exports = { fetchToFile, shrinkRemoteVideo, splitRemoteVideo, shrinkPartsRemoteVideo, isTikTok, isX, xStatusId, xDownload, isXvid, assertXvidAllowed, tikwmDownload, downloadVideo, downloadAudio, downloadVideoBuffer, downloadImageBuffer, playSong, tts, runAction, describe, LANG_RE, videoSafety, moovIsFirst, ensureWhatsAppVideo };
