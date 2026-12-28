const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const updates = require('./updates');
const { cookieFile } = require('./ytdlp');

/**
 * Hidden owner self-test (.updatev / .update v, v3.1.2): version check
 * against GitHub plus quick reachability probes of every download route,
 * so the owner can verify a rollout before telling customers to .update.
 * Never prints secrets: cookie file is reported as present + age only.
 */

const TIMEOUT = 8_000;

const probe = (label, fn) =>
  Promise.resolve()
    .then(fn)
    .then((detail) => ({ label, ok: true, detail: detail || '' }))
    .catch((e) => ({ label, ok: false, detail: String(e.message || e).split('\n')[0].slice(0, 80) }));

// Panels keep yt-dlp/ffmpeg in ./bin (bootstrap puts it first on PATH,
// but check there directly too so the probe never false-fails).
const binVersion = (cmd, args) => {
  const local = path.join(__dirname, '..', 'bin', process.platform === 'win32' ? `${cmd}.exe` : cmd);
  const exe = fs.existsSync(local) ? local : cmd;
  return new Promise((resolve, reject) =>
    execFile(exe, args, { timeout: TIMEOUT }, (err, out, errOut) => {
      if (err) return reject(new Error(err.code === 'ENOENT' ? 'not found' : 'failed to run'));
      resolve(String(out || errOut).split('\n')[0].trim().slice(0, 60));
    })
  );
};

async function httpOk(url, opts = {}) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT), redirect: 'follow', ...opts });
  if (!res.ok) throw new Error(`answered ${res.status}`);
  return `http ${res.status}`;
}

function cookiesCheck() {
  const file = cookieFile();
  if (!file) throw new Error('no cookies.txt found');
  const days = Math.floor((Date.now() - fs.statSync(file).mtimeMs) / 86_400_000);
  return days <= 0 ? 'present, updated today' : `present, ${days}d old${days >= 7 ? ' — refresh due' : ''}`;
}

/** Latest package version on GitHub, or null when it cannot be read. */
async function latestVersion() {
  try {
    const res = await fetch(
      `https://raw.githubusercontent.com/${config.updateRepo}/${config.updateBranch}/package.json`,
      { signal: AbortSignal.timeout(TIMEOUT), headers: { 'user-agent': `${config.botName}-bot` } }
    );
    if (!res.ok) return null;
    return (await res.json()).version || null;
  } catch {
    return null;
  }
}

async function report() {
  const current = require('../package.json').version;
  const spotifyBase = (process.env.SPOTIFY_DL_API ?? 'https://jerrycoder.oggyapi.workers.dev').replace(/\/+$/, '');
  const tikwmBase = (process.env.TIKWM_API_URL || 'https://www.tikwm.com/api/').replace(/\/?$/, '/');

  const [pending, latest, checks] = await Promise.all([
    updates.pending().catch((e) => ({ error: e })),
    latestVersion(),
    Promise.all([
      probe('yt-dlp', () => binVersion('yt-dlp', ['--version'])),
      probe('ffmpeg', () => binVersion('ffmpeg', ['-version'])),
      probe('spotify route', () => {
        if (!spotifyBase) throw new Error('disabled (SPOTIFY_DL_API blank)');
        return httpOk(`${spotifyBase}/search/spotify?q=test`);
      }),
      probe('soundcloud route', () => httpOk('https://soundcloud.com')),
      probe('audius route', () =>
        httpOk('https://discoveryprovider.audius.co/v1/tracks/search?query=test&app_name=VORTEX')),
      probe('tikwm route', () => {
        if (/^off$/i.test(process.env.TIKWM_API_URL || '')) throw new Error('disabled (TIKWM_API_URL=off)');
        return httpOk(`${tikwmBase}?url=${encodeURIComponent('https://www.tiktok.com/@tiktok/video/7106594312292453675')}`);
      }),
      probe('cookies', async () => cookiesCheck()),
    ]),
  ]);

  const lines = [`🌀 *${config.botName} self-test*`, `🔖 running: v${current}`];
  if (pending.error) {
    lines.push(`❌ github check failed: ${String(pending.error.message).split('\n')[0]}`);
  } else {
    const head = pending.head;
    const title = String(head.commit.message).split(/\r?\n/)[0];
    const date = String(head.commit.committer?.date || '').slice(0, 10);
    lines.push(`🔖 github: ${latest ? `v${latest}` : 'version unreadable'} (${head.sha.slice(0, 7)}${date ? `, ${date}` : ''})`);
    lines.push(`   "${title}"`);
    lines.push(pending.upToDate
      ? '✅ up to date, nothing to roll out'
      : `🔔 update available — send ${config.prefix}update to install`);
  }
  lines.push('');
  for (const c of checks) lines.push(`${c.ok ? '✅' : '❌'} ${c.label}${c.detail ? ` — ${c.detail}` : ''}`);
  const failed = checks.filter((c) => !c.ok).length;
  lines.push('', failed ? `⚠️ ${failed} check(s) failing — fix before rollout` : '✅ all routes answering, safe to roll out');
  return lines.join('\n');
}

module.exports = { report };
