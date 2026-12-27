const fs = require('fs');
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
  const fileRes = await fetch(link, { signal: AbortSignal.timeout(120_000) });
  if (!fileRes.ok) throw new Error(`Cobalt file answered ${fileRes.status}`);
  const buf = Buffer.from(await fileRes.arrayBuffer());
  if (!buf.length || buf.length > config.maxMb * 1024 * 1024) throw new Error('Cobalt file empty or too big.');
  const file = tmpName(audioOnly ? 'mp3' : 'mp4');
  fs.writeFileSync(file, buf);
  return file;
}

const isTikTok = (url) => /(?:^|\.)tiktok\.com\//i.test(String(url || ''));

/**
 * TikTok via the tikwm API (no key; TIKWM_API_URL repoints, "off" disables).
 * yt-dlp's TikTok extractor currently false-reports live videos as
 * "Video not available, status code 10231" even on the latest release
 * (verified 2026-12-27 on video 7714773635268939016, which tikwm serves
 * fine), so tikwm goes first for TikTok and yt-dlp is the fallback.
 * Returns a temp file path, or throws.
 */
async function tikwmDownload(url, audioOnly) {
  const base = (process.env.TIKWM_API_URL || 'https://www.tikwm.com/api/').replace(/\/?$/, '/');
  if (/^off$/i.test(process.env.TIKWM_API_URL || '')) throw new Error('tikwm disabled');
  const res = await fetch(`${base}?url=${encodeURIComponent(url)}&hd=1`, {
    signal: AbortSignal.timeout(30_000),
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  });
  const data = await res.json().catch(() => ({}));
  const d = data?.data;
  if (!res.ok || data.code !== 0 || !d) throw new Error(`tikwm: ${data.msg || res.status}`);
  const link = audioOnly
    ? d.music || d.music_info?.play
    : d.hdplay || d.play || (Array.isArray(d.images) ? d.images[0] : null);
  if (!link) throw new Error('tikwm: no media in response');
  const fileRes = await fetch(link, {
    signal: AbortSignal.timeout(180_000),
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', referer: 'https://www.tiktok.com/' },
  });
  if (!fileRes.ok) throw new Error(`tikwm file answered ${fileRes.status}`);
  const declared = Number(fileRes.headers.get('content-length')) || 0;
  if (declared > config.maxMb * 1024 * 1024) throw new Error('That file is too big to send.');
  const buf = Buffer.from(await fileRes.arrayBuffer());
  if (!buf.length || buf.length > config.maxMb * 1024 * 1024) throw new Error('That file is too big to send.');
  const isImage = !audioOnly && !d.play && Array.isArray(d.images) && d.images.length;
  const file = tmpName(audioOnly ? 'mp3' : isImage ? 'jpg' : 'mp4');
  fs.writeFileSync(file, buf);
  return file;
}

/**
 * TikTok: tikwm first, then yt-dlp. Everything else: yt-dlp first (with its
 * own fallback chain). Cobalt last if configured. Returns a temp file.
 */
async function fetchMediaFile(args, url, audioOnly) {
  if (isTikTok(url)) {
    try {
      return await tikwmDownload(url, audioOnly);
    } catch (e) {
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

async function downloadVideo(sock, jid, url, quoted) {
  assertUrl(url);
  const maxMb = config.maxMb;
  const file = await fetchMediaFile([
    '-f', `bv*[filesize<${maxMb}M][ext=mp4]+ba[ext=m4a]/b[filesize<${maxMb}M][ext=mp4]/bv*+ba/b`,
    '--merge-output-format', 'mp4',
    '--max-filesize', `${maxMb}M`,
    '--print', 'after_move:filepath',
    '-o', outTemplate(),
    url,
  ], url, false);
  try {
    const size = fs.statSync(file).size / 1024 / 1024;
    if (size > maxMb) throw new Error(`File is ${size.toFixed(0)}MB, over the ${maxMb}MB limit.`);
    if (/\.jpe?g$/i.test(file)) { // TikTok photo post via tikwm
      await sock.sendMessage(jid, { image: { url: file }, caption: `✅ Downloaded by ${config.botName}` }, { quoted });
    } else {
      await sock.sendMessage(jid, { video: { url: file }, caption: `✅ Downloaded by ${config.botName}`, mimetype: 'video/mp4' }, { quoted });
    }
  } finally {
    cleanup(file);
  }
}

async function downloadAudio(sock, jid, url, quoted) {
  assertUrl(url);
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

module.exports = { isTikTok, tikwmDownload, downloadVideo, downloadAudio, downloadVideoBuffer, downloadImageBuffer, playSong, tts, runAction, describe, LANG_RE };
