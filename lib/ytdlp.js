const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const store = require('./store');
const { run } = require('./utils');
const { ytdlpReady, binaryPath } = require('./bootstrap');

const ROOT = path.join(__dirname, '..');
const MAX_JOBS = 2; // small hosts choke on several ffmpeg conversions at once

/** Cookie file for yt-dlp (fixes YouTube's "Sign in to confirm you're not a bot"). */
function cookieFile() {
  const candidates = [process.env.YTDLP_COOKIES, path.join(store.DIR, 'cookies.txt'), path.join(ROOT, 'cookies.txt')];
  return candidates.find((f) => f && fs.existsSync(f)) || null;
}

// Recent yt-dlp needs a JavaScript runtime for YouTube. Use this server's Node if yt-dlp supports the flag.
let jsRuntimeArgs;
function jsRuntime() {
  if (jsRuntimeArgs === undefined) {
    try {
      const help = execFileSync(binaryPath('yt-dlp'), ['--help'], { maxBuffer: 10 * 1024 * 1024 }).toString();
      jsRuntimeArgs = help.includes('--js-runtimes') ? ['--js-runtimes', `node:${process.execPath}`] : [];
    } catch {
      return [];
    }
  }
  return jsRuntimeArgs;
}

const COMMON = [
  '--no-playlist', '--no-warnings', '--no-simulate', '--restrict-filenames', '--no-progress',
  '--socket-timeout', '10', '--retries', '2', '--fragment-retries', '2', '-N', '4',
];
// Operator escape hatch, e.g. YTDLP_EXTRA_ARGS="--proxy http://host:port"
const extraArgs = () => (process.env.YTDLP_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);

/** Flags every yt-dlp call gets. Evaluated per call so a new cookies file works without a restart. */
function baseArgs() {
  const cookies = cookieFile();
  return [...COMMON, ...jsRuntime(), ...extraArgs(), ...(cookies ? ['--cookies', cookies] : [])];
}

const isYouTube = (args) => args.some((a) => /youtube\.com|youtu\.be|ytsearch/i.test(String(a)));
const isXvidArgs = (args) => args.some((a) => /(?:^|[/.])xvideos\.[a-z]+\//i.test(String(a)));
const isInstagram = (args) => args.some((a) => /instagram\.com/i.test(String(a)));

/**
 * Fallback attempts when the first try is blocked (expired cookies, bot check,
 * login wall, 403). Expired cookies are worse than none — sites reject the
 * stale session outright — so retrying without them rescues public posts.
 * For YouTube, alternate player clients often slip past the datacenter-IP bot
 * check that kills the default web client. Order matters: cheapest first.
 */
function attempts(args) {
  const cookies = cookieFile();
  const client = (name, withCookies = false) => ({
    label: `${withCookies ? 'cookies+' : ''}youtube:${name}`,
    extra: [
      ...(withCookies && cookies ? ['--cookies', cookies] : []),
      '--extractor-args', `youtube:player_client=${name}`,
    ],
  });
  // Proven chain (v3.0.2, tested 2026-12-24 incl. an 8:50 track fetched via
  // default, tv and mweb): default+cookies, tv, mweb, cookies+tv, then
  // no-cookie default (stale cookies are worse than none). android_vr is
  // dropped (its https formats 403 without a GVS PO token) and ios is
  // dropped (SABR-only, lists no formats) — both were dead rungs that only
  // added latency before the SoundCloud fallback.
  // Adult sites never get the bundled YouTube cookies (discreet + pointless).
  if (isXvidArgs(args)) return [{ label: 'plain', extra: [] }];
  const list = [{ label: cookies ? 'cookies' : 'plain', extra: cookies ? ['--cookies', cookies] : [] }];
  if (isYouTube(args)) {
    list.push(client('tv'), client('mweb'));
    if (cookies) {
      // Dec 27: Railway's datacenter IP got the bot-wall on every rung above
      // even with fresh bundled cookies, while the same cookies fetched fine
      // from a clean IP. mweb+cookies and web_embedded(+cookies) are the
      // clients yt-dlp's PO-token guide points at for flagged IPs; both
      // verified answering with cookies. Extra rungs only run after a block,
      // so the happy path costs nothing.
      list.push(client('tv', true), client('mweb', true), client('web_embedded', true), client('web_embedded'), { label: 'no-cookies', extra: [] });
    } else {
      list.push(client('web_embedded'));
    }
  } else if (cookies) {
    list.push({ label: 'no-cookies', extra: [] });
  }
  if (isInstagram(args)) {
    list.push({
      label: 'instagram:mobile-ua',
      extra: ['--user-agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'],
    });
  }
  return list;
}

/** Errors worth retrying with another attempt; anything else fails fast. */
function isBlockError(e) {
  const m = `${e?.message || e}\n${e?.stderr || ''}`;
  // TikTok status 10231 is a false "not available" (region/login wall):
  // the video exists, so it is worth the no-cookies rung, not fail-fast.
  if (/status code 10231/i.test(m)) return true;
  if (/unavailable|private video|removed|no longer available|max-filesize|larger than max|unsupported url|not a valid/i.test(m)) return false;
  if (e?.killed || e?.signal) return true; // per-rung timeout killed it: next rung may be faster
  return /sign in|not a bot|cookies|login required|log in|403|401|429|rate.?limit|blocked|checkpoint|challenge|empty media response|unable to extract|http error|requested format is not available|no video formats|timed? ?out|etimedout|econnreset|econnrefused|socket|network|temporary failure/i.test(m);
}

let running = 0;
const waiting = [];

async function ytdlp(args, opts) {
  await ytdlpReady();
  if (running >= MAX_JOBS) await new Promise((r) => waiting.push(r));
  running++;
  try {
    const tries = attempts(args);
    // Per-rung timeout: a hung rung must not eat the whole budget (the old
    // 5-minute timeout × 5 attempts could hang ~25 minutes before fallback).
    // Non-YouTube rungs cap at 2 min too: with no cap they inherited the
    // 5-minute run() default, and cookies+no-cookies rungs after a failed
    // tikwm/X attempt could add ~10 silent minutes (TikTok .dl hang,
    // 2027-01-01). A rung that hasn't finished in 2 min won't rescue it.
    const rungTimeout = opts?.rungTimeout || (isYouTube(args) ? 180_000 : Math.min(opts?.timeout || 120_000, 120_000));
    let lastErr;
    for (let i = 0; i < tries.length; i++) {
      try {
        return await run('yt-dlp', [...COMMON, ...jsRuntime(), ...extraArgs(), ...tries[i].extra, ...args], { ...opts, timeout: rungTimeout });
      } catch (e) {
        lastErr = e;
        if (e.code === 101 && e.stdout) throw e; // --max-downloads "success" exit, caller handles it
        if (i === tries.length - 1 || !isBlockError(e)) throw e;
        console.warn(`yt-dlp ${tries[i].label} blocked, trying ${tries[i + 1].label}: ${String(e.message).split('\n')[0]}`);
      }
    }
    throw lastErr;
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/**
 * Friendlier wording for the errors people actually hit on servers.
 * Never return the raw yt-dlp dump: it leaks issue-tracker URLs and
 * "report this issue" text into chat (seen live on a TikTok .dl).
 */
function explain(e) {
  const m = String(e?.message || e);
  if (/enospc|no space left/i.test(m)) return 'Server storage quota hit — caches cleaned, but that file is still too big to store here. Try a shorter video.';
  if (/sign in to confirm|not a bot|cookies|login required|log in|empty media response|checkpoint|challenge/i.test(m)) {
    return 'That site is blocking this server right now (tried with and without cookies). Try again later, or the owner can refresh cookies with .setcookies.';
  }
  if (/not installed|enoent/i.test(m)) return 'The downloader is not ready on the server yet. Wait a minute after startup and try again.';
  if (/status code 10231|video not available/i.test(m)) return 'TikTok would not serve that video to this server. Try again in a bit, or send the link again.';
  if (/private|removed|no longer available|unavailable|does not exist|not found|404/i.test(m)) return 'That post is unavailable (private, removed, or the link is wrong).';
  if (/max-filesize|larger than max|too big|too large/i.test(m)) return 'That file is too big to send.';
  if (/unsupported url|not a valid|no video formats|requested format|no video could be found|no media/i.test(m)) return 'No downloadable video found at that link. It may be age-restricted, private, or photo-only.';
  if (/timed? ?out|etimedout|econnreset|econnrefused|socket|network|temporary failure|http error 5|aborted|stalled/i.test(m)) return 'That download stalled and was stopped. Try again.';
  if (/403|401|429|rate.?limit|blocked/i.test(m)) return 'That site refused the download from this server. Try again later.';
  // Anything else: first line only, no URLs, capped — never the raw dump.
  const clean = m.split('\n')[0].replace(/https?:\/\/\S+/g, '').replace(/^error:\s*/i, '').trim();
  return clean && clean.length <= 160 ? clean : 'Download failed. Try again, or send a different link.';
}

module.exports = { ytdlp, cookieFile, explain, attempts, isBlockError };
