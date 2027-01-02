const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const store = require('./store');
const { binaryPath, ensureBinaries } = require('./bootstrap');

/**
 * .xv — XVideos search/download, reconciled with the old hidden .xvid
 * (v3.2.6) instead of duplicating it. One gate for every adult path
 * (.xv, .xvid alias, .dl/.audio adult links, Riri actions):
 *   - ON by default; persisted in-chat .xv on|off|status switch
 *     (owner/sudo, store.db.xvOn); XV_ENABLED=false in env is a
 *     hard-off that the switch cannot override
 *   - owner/sudo only, private chats only (groups refused)
 *   - queries, search results and link slugs suggesting minors,
 *     non-consent or hidden cameras are refused/skipped
 *   - https://*.xvideos.com URLs only, checked with the URL parser
 *   - yt-dlp via execFile arg array (never a shell), --no-playlist,
 *     MP4 <=480p, timeout, size cap, one download at a time,
 *     unique temp dir deleted after success or failure
 * Listed in the menu like any other command, but using it stays
 * owner/sudo + private chat only. Bare media, short errors, full
 * errors in logs.
 */

const SEARCH_TTL_MS = 2 * 60 * 1000;
const MAX_RESULTS = 5;

const envEnabled = () => config.xvEnabled === true;
const switchOn = () => store.db.xvOn !== false;
const enabled = () => envEnabled() && switchOn();
function setSwitch(on) {
  store.db.xvOn = on === true;
  store.saveNow();
  if (!on) pending.clear(); // a switched-off bot keeps no live search lists
  return switchOn();
}
const maxMb = () => Math.max(1, Number(config.xvMaxMb) || 100);
const timeoutMs = () => Math.max(30_000, Number(config.xvTimeoutMs) || 600_000);

/** Owner/sudo in a private chat, feature enabled. Returns a refusal or null. */
function permissionRefusal(ctx) {
  if (!envEnabled()) return 'that is hard-off on this bot (XV_ENABLED=false in env). remove that or set XV_ENABLED=true to enable it (18+ only, whatsapp ban risk is yours).';
  if (!switchOn()) return 'xv is OFF. turn it on with .xv on (owner/sudo, private chat).';
  if (!(ctx.isOwner || ctx.isSudo)) return 'owner/sudo only.';
  if (ctx.isGroup) return 'private chat only.';
  return null;
}

/**
 * Strict URL validation with the URL parser: https only, hostname is
 * xvideos.com or a subdomain of it, no credentials, no explicit port.
 * Returns the normalized URL string, or null.
 */
function validateXvUrl(input) {
  let u;
  try {
    u = new URL(String(input || '').trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'xvideos.com' && !host.endsWith('.xvideos.com')) return null;
  if (u.username || u.password || u.port) return null;
  return u.toString();
}

/** Any xvideos host incl. country domains — detection only, for gating .dl etc. */
const isAdultHost = (url) => /(?:^|[/.])xvideos\.[a-z]+\//i.test(String(url || ''));

// --- Content filter -------------------------------------------------------
// Normalize so slug/leet/concatenated variants still match:
// "school-girl", "sch00lgirl", "hidden_cam", "t33n" all collapse.
function normalize(text) {
  let s = String(text || '');
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  s = s.toLowerCase()
    .replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e')
    .replace(/4/g, 'a').replace(/5/g, 's').replace(/7/g, 't')
    .replace(/[@]/g, 'a').replace(/[$]/g, 's')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return s;
}

const BLOCKED_PHRASES = [
  // minors / age-coded
  'teen', 'teens', 'teenager', 'teenagers', 'preteen', 'tween', 'minor', 'minors',
  'underage', 'under age', 'child', 'children', 'kid', 'kids', 'schoolgirl', 'schoolboy',
  'school girl', 'school boy', 'school uniform', 'loli', 'lolita', 'shota', 'jailbait',
  'barely legal', 'barely eighteen', 'just turned eighteen', 'young girl', 'young boy',
  'little girl', 'little boy', 'small girl', 'small boy', 'baby girl', 'baby boy',
  'daughter', 'stepdaughter', 'step daughter', 'stepsister', 'step sister',
  'babysitter', 'babysitting', 'nanny cam', 'freshman', 'high school', 'middle school',
  'primary school', 'kindergarten', 'cp', 'pthc', 'pedo', 'pedophile', 'paedo',
  // non-consent
  'rape', 'raped', 'raping', 'forced', 'forcing', 'nonconsensual', 'non consensual',
  'nonconsent', 'non consent', 'unwilling', 'asleep', 'sleeping', 'passed out',
  'unconscious', 'drugged', 'chloroform', 'kidnapped', 'kidnap', 'abducted',
  'blackmail', 'blackmailed', 'coerced', 'coercion', 'revenge porn', 'leaked',
  'hacked', 'crying', 'begging to stop', 'without consent', 'no consent',
  'molest', 'molested', 'molesting', 'abuse', 'abused',
  // hidden camera / voyeur
  'hidden cam', 'hidden camera', 'hiddencam', 'spy cam', 'spycam', 'voyeur',
  'peeping', 'upskirt', 'up skirt', 'downblouse', 'changing room', 'locker room',
  'shower cam', 'toilet cam', 'secretly filmed', 'secretly recorded',
  'secret recording', 'unaware', 'caught on cam', 'cctv',
];

/** True when text (query, title, or URL slug) suggests blocked content. */
function isBlockedContent(text) {
  const norm = normalize(text);
  if (!norm) return false;
  const padded = ` ${norm} `;
  const compact = norm.replace(/ /g, '');
  for (const phrase of BLOCKED_PHRASES) {
    if (padded.includes(` ${phrase} `)) return true;
    // concatenated slug form, e.g. "schoolgirl", "hiddencamera", "nonconsent"
    const pc = phrase.replace(/ /g, '');
    if (pc.length >= 6 && compact.includes(pc)) return true;
  }
  // numeric ages under 18: "16yo", "17 years old", "u18", "under 18", "16 y o"
  // (normalize() already turned 1->i, 7->t etc, so check the raw-ish text too)
  const raw = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  if (/\b(?:u|under)\s*18\b/.test(raw)) return true;
  if (/\b1[0-7]\s*(?:yo|yrs?|years?\s*old|y\s*o)\b/.test(raw)) return true;
  if (/\b[1-9]\s*(?:yo|yrs?|years?\s*old|y\s*o)\b/.test(raw)) return true;
  if (/\bage\s*1[0-7]\b/.test(raw)) return true;
  return false;
}

/** Filter check for a link: slug + query text, decoded. */
function urlBlocked(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return true; }
  return isBlockedContent(`${u.pathname} ${u.search}`);
}

// --- Search ---------------------------------------------------------------
const decodeEntities = (s) => String(s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .trim();

/**
 * Parse XVideos search HTML into [{title, duration, url}], filtered,
 * deduped, top MAX_RESULTS. Pure function — unit-tested with fixture
 * HTML, never needs a live fetch in tests.
 */
function parseSearchResults(html) {
  const out = [];
  const seen = new Set();
  const anchorRe = /<a\b[^>]*href="((?:https:\/\/[^"]*)?\/video[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(String(html || ''))) && out.length < MAX_RESULTS) {
    const href = decodeEntities(m[1]);
    const url = validateXvUrl(href.startsWith('http') ? href : `https://www.xvideos.com${href.startsWith('/') ? '' : '/'}${href}`);
    if (!url) continue;
    const key = url.split('?')[0];
    if (seen.has(key)) continue;
    const tag = m[0].slice(0, m[0].indexOf('>') + 1);
    const titleAttr = tag.match(/\btitle="([^"]*)"/i)?.[1];
    const innerText = decodeEntities(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const altAttr = m[2].match(/\balt="([^"]*)"/i)?.[1];
    const title = decodeEntities(titleAttr || altAttr || innerText);
    if (!title || title.length < 3) continue;
    // duration sits near the thumb block, just after the anchor
    const tail = String(html).slice(m.index, m.index + 1200);
    const duration = decodeEntities(
      tail.match(/class="[^"]*duration[^"]*"[^>]*>([^<]+)</i)?.[1]
      || tail.match(/>\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*</)?.[1]
      || tail.match(/>\s*(\d+\s*(?:min|sec)[^<]*)</i)?.[1]
      || ''
    );
    if (isBlockedContent(title) || urlBlocked(url)) continue;
    seen.add(key);
    out.push({ title, duration, url });
  }
  return out;
}

async function searchXv(query, fetchImpl = fetch) {
  const url = `https://www.xvideos.com/?k=${encodeURIComponent(query)}`;
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(30_000),
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
  });
  if (!res.ok) throw new Error(`search answered ${res.status}`);
  return parseSearchResults(await res.text());
}

// Pending numbered lists: chatJid|sender -> {results, expiresAt}
const pending = new Map();
function setPending(key, results, now = Date.now()) {
  pending.set(key, { results, expiresAt: now + SEARCH_TTL_MS });
}
function takePending(key, now = Date.now()) {
  const entry = pending.get(key);
  if (!entry) return null;
  if (now > entry.expiresAt) {
    pending.delete(key);
    return null;
  }
  return entry.results;
}
function clearPending(key) {
  pending.delete(key);
}

// --- Download -------------------------------------------------------------
let downloading = false;
const isBusy = () => downloading;

/** yt-dlp argument array (exported for tests: no shell, flags exact). */
function downloadArgs(url, outTemplate, ffmpegPath) {
  return [
    '--no-playlist',
    '--no-warnings',
    '--no-progress',
    '--restrict-filenames',
    '--socket-timeout', '15',
    '--retries', '2',
    '--fragment-retries', '2',
    '-f', 'bv*[height<=480][ext=mp4]+ba[ext=m4a]/b[height<=480][ext=mp4]/b[height<=480]',
    '--merge-output-format', 'mp4',
    ...(ffmpegPath ? ['--ffmpeg-location', ffmpegPath] : []),
    '--max-filesize', `${maxMb()}M`,
    '-o', outTemplate,
    '--',
    url,
  ];
}

function runExecFile(bin, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 1024 * 1024 * 20 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        err.stdout = String(stdout || '');
        return reject(err);
      }
      resolve(String(stdout || ''));
    });
  });
}

/**
 * Download one validated URL and send the MP4 to the private chat.
 * deps are injectable for unit tests (mock exec/send, no live download).
 */
async function downloadAndSend(sock, jid, url, deps = {}) {
  const exec = deps.execFile || runExecFile;
  const send = deps.sendMessage || ((to, content) => sock.sendMessage(to, content));
  if (downloading) {
    const e = new Error('busy');
    e.userMessage = 'one download at a time — wait for the current one to finish.';
    throw e;
  }
  downloading = true;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-xv-'));
  try {
    if (!deps.execFile) await ensureBinaries().catch(() => {});
    const outTemplate = path.join(dir, 'video.%(ext)s');
    await exec(binaryPath('yt-dlp'), downloadArgs(url, outTemplate, binaryPath('ffmpeg')), timeoutMs());
    const files = fs.readdirSync(dir).filter((f) => /\.mp4$/i.test(f));
    if (!files.length) throw new Error('yt-dlp finished but produced no mp4');
    const file = path.join(dir, files[0]);
    const sizeMb = fs.statSync(file).size / 1024 / 1024;
    if (sizeMb > maxMb()) {
      const e = new Error(`file ${sizeMb.toFixed(0)}MB over limit`);
      e.userMessage = `that file is ${sizeMb.toFixed(0)}MB, over the ${maxMb()}MB limit.`;
      throw e;
    }
    await send(jid, { video: { url: file }, mimetype: 'video/mp4' });
    return { file: files[0], sizeMb };
  } finally {
    downloading = false;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Short chat error for a download/search failure; full error stays in logs. */
function shortError(e) {
  if (e?.userMessage) return e.userMessage;
  const m = `${e?.message || e}\n${e?.stderr || ''}`;
  if (/max-filesize|larger than max/i.test(m)) return `that file is over the ${maxMb()}MB limit.`;
  if (/timed? ?out|etimedout|killed/i.test(m)) return 'that download timed out. try again.';
  if (/enoent|not installed/i.test(m)) return 'downloader not ready on the server yet. try again in a minute.';
  if (/403|401|429|blocked|rate.?limit/i.test(m)) return 'the site refused that download. try again later.';
  if (/unavailable|private|removed|404|not found/i.test(m)) return 'that video is unavailable.';
  return 'could not fetch that one.';
}

module.exports = {
  enabled,
  envEnabled,
  switchOn,
  setSwitch,
  maxMb,
  timeoutMs,
  permissionRefusal,
  validateXvUrl,
  isAdultHost,
  isBlockedContent,
  urlBlocked,
  parseSearchResults,
  searchXv,
  setPending,
  takePending,
  clearPending,
  SEARCH_TTL_MS,
  MAX_RESULTS,
  downloadArgs,
  downloadAndSend,
  isBusy,
  shortError,
  _pending: pending,
};
