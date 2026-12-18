const fs = require('fs');
const googleTTS = require('google-tts-api');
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

/** yt-dlp first (with its own fallback chain), Cobalt last if configured. Returns a temp file. */
async function fetchMediaFile(args, url, audioOnly) {
  try {
    const file = lastLine(await dl(args));
    if (file && fs.existsSync(file)) return file;
    throw new Error('Nothing was downloaded.');
  } catch (e) {
    try {
      return await cobaltDownload(url, audioOnly);
    } catch {
      throw e; // keep yt-dlp's clearer error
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
    await sock.sendMessage(jid, { video: { url: file }, caption: `✅ Downloaded by ${config.botName}`, mimetype: 'video/mp4' }, { quoted });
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

  const parts = await googleTTS.getAllAudioBase64(text, {
    lang,
    slow: false,
    host: 'https://translate.google.com',
    splitPunct: ',.?!',
  });
  const mp3 = Buffer.concat(parts.map((p) => Buffer.from(p.base64, 'base64')));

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

module.exports = { downloadVideo, downloadAudio, downloadVideoBuffer, downloadImageBuffer, playSong, tts, runAction, describe, LANG_RE };
