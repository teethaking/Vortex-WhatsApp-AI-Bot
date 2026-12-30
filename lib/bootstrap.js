const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { execFile } = require('child_process');

/**
 * Bot hosting panels (Spaceify, bot-hosting, Railway…) usually only give
 * Node — no yt-dlp, no ffmpeg, no ffprobe, and `npm install` often skips
 * optionalDependencies, so the old "ffmpeg from ffmpeg-static" plan left
 * Spaceify with nothing (seen live 2026-12-28: .updatev yt-dlp ❌ ffmpeg ❌,
 * ffprobe was never installed at all).
 *
 * This bootstrap makes all three exist, in order per binary:
 *   1. a working copy already cached in ./bin (verified by running it)
 *   2. a working system copy on PATH (outside ./bin)
 *   3. ffmpeg only: the optional `ffmpeg-static` npm package, if installed
 *   4. download a standalone static build into ./bin (arch-aware, retried,
 *      chmod +x, verified by running --version/-version before it counts)
 * ./bin goes first on PATH and binaryPath() resolves the exact same paths
 * for the bot and for the .updatev probe, so they can never disagree.
 * A failed download is retried on the next ensureBinaries() call (startup
 * or .updatev), never cached as "done".
 */

const BIN = process.env.VORTEX_BIN_DIR
  ? path.resolve(process.env.VORTEX_BIN_DIR)
  : path.join(__dirname, '..', 'bin');
const isWin = process.platform === 'win32';
const exe = (name) => (isWin ? `${name}.exe` : name);
const localPath = (name) => path.join(BIN, exe(name));
const DAY = 24 * 60 * 60 * 1000;
const VERSION_ARGS = { 'yt-dlp': ['--version'], ffmpeg: ['-version'], ffprobe: ['-version'] };

/** Exact path the bot runs for a binary: ./bin copy when present, else PATH lookup. */
function binaryPath(name) {
  const local = localPath(name);
  return fs.existsSync(local) ? local : name;
}

function runVersion(file, name, timeout = 15_000) {
  return new Promise((resolve) => {
    execFile(file, VERSION_ARGS[name] || ['--version'], { timeout }, (err, stdout, stderr) => {
      if (err) return resolve(null);
      const line = String(stdout || stderr || '').split('\n')[0].trim();
      resolve(line || 'ok');
    });
  });
}

/** System copy on PATH, ignoring ./bin (which we prepend ourselves). */
function systemPath(name) {
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir || path.resolve(dir) === BIN) continue;
    const candidate = path.join(dir, exe(name));
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { /* keep looking */ }
  }
  return null;
}

function isMusl() {
  if (process.platform !== 'linux') return false;
  try {
    return !process.report.getReport().header.glibcVersionRuntime;
  } catch {
    return fs.existsSync('/etc/alpine-release');
  }
}

function ytdlpAsset(platform = process.platform, arch = process.arch, musl = isMusl()) {
  const arm = arch === 'arm64';
  if (platform === 'linux') {
    const base = musl ? 'yt-dlp_musllinux' : 'yt-dlp_linux';
    if (arm) return `${base}_aarch64`;
    if (arch === 'arm') return musl ? null : 'yt-dlp_linux_armv7l.zip';
    return base;
  }
  if (platform === 'darwin') return 'yt-dlp_macos';
  if (platform === 'win32') return arm ? 'yt-dlp_arm64.exe' : 'yt-dlp.exe';
  return null;
}

// eugeneware/ffmpeg-static publishes static ffmpeg AND ffprobe single
// binaries (.gz) per platform/arch — no tar/xz unpacking needed on panels.
const FFMPEG_RELEASE = 'b6.1.1';
function ffmpegAsset(name, platform = process.platform, arch = process.arch) {
  const a = { x64: 'x64', arm64: 'arm64', arm: 'arm', ia32: 'ia32' }[arch];
  if (!a) return null;
  if (platform === 'linux') return `${name}-linux-${a}.gz`;
  if (platform === 'darwin') return a === 'x64' || a === 'arm64' ? `${name}-darwin-${a}.gz` : null;
  if (platform === 'win32') return a === 'x64' ? `${name}-win32-x64.gz` : null;
  return null;
}

function downloadUrl(name) {
  if (name === 'yt-dlp') {
    const asset = ytdlpAsset();
    // The armv7l build only ships as a zip we cannot unpack dependency-free.
    if (!asset || asset.endsWith('.zip')) return null;
    return `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}`;
  }
  const asset = ffmpegAsset(name);
  return asset
    ? `https://github.com/eugeneware/ffmpeg-static/releases/download/${FFMPEG_RELEASE}/${asset}`
    : null;
}

async function fetchBuffer(url, timeout = 180_000) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
    headers: { 'user-agent': 'vortex-bot-bootstrap' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.split('/').pop()}`);
  return Buffer.from(await res.arrayBuffer());
}

async function downloadBinary(name) {
  const url = downloadUrl(name);
  if (!url) throw new Error(`no standalone ${name} build for ${process.platform}/${process.arch}`);
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      console.log(`[bootstrap] downloading ${name} (${process.platform}/${process.arch}, attempt ${attempt}/3)...`);
      let buf = await fetchBuffer(url);
      if (url.endsWith('.gz')) buf = zlib.gunzipSync(buf);
      if (buf.length < 1_000_000) throw new Error('download looks incomplete');
      const dest = localPath(name);
      const tmp = `${dest}.part`;
      fs.writeFileSync(tmp, buf);
      fs.chmodSync(tmp, 0o755);
      const version = await runVersion(tmp, name);
      if (!version) {
        fs.rmSync(tmp, { force: true });
        throw new Error('downloaded binary did not run (wrong arch or blocked exec?)');
      }
      fs.renameSync(tmp, dest);
      fs.chmodSync(dest, 0o755);
      console.log(`[bootstrap] ${name} ready in ./bin — ${version.slice(0, 60)}`);
      return dest;
    } catch (e) {
      lastErr = e;
      console.warn(`[bootstrap] ${name} download attempt ${attempt} failed: ${e.message}`);
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 3000));
    }
  }
  throw lastErr;
}

async function ensureOne(name) {
  const local = localPath(name);
  // 0. A working system copy makes the ./bin duplicate (~70MB each) pure
  //    waste on a small panel disk — verify system, drop the duplicate.
  const systemFirst = systemPath(name);
  if (systemFirst && fs.existsSync(local) && (await runVersion(systemFirst, name))) {
    fs.rmSync(local, { force: true });
    console.log(`[bootstrap] ${name} ok (system ${systemFirst}) — removed duplicate ./bin copy`);
    return systemFirst;
  }
  // 1. Cached ./bin copy — but verify it runs; a corrupt/wrong-arch leftover
  //    from a previous host must not shadow a fresh download forever.
  if (fs.existsSync(local)) {
    try { fs.chmodSync(local, 0o755); } catch { /* read-only fs: run check decides */ }
    const version = await runVersion(local, name);
    if (version) {
      console.log(`[bootstrap] ${name} ok (./bin) — ${version.slice(0, 60)}`);
      return local;
    }
    console.warn(`[bootstrap] ./bin/${exe(name)} exists but does not run, replacing it.`);
    fs.rmSync(local, { force: true });
  }
  // 2. Working system copy.
  const system = systemPath(name);
  if (system && (await runVersion(system, name))) {
    console.log(`[bootstrap] ${name} ok (system ${system})`);
    return system;
  }
  // 3. ffmpeg from the optional npm package when the panel installed it.
  if (name === 'ffmpeg') {
    try {
      const src = require('ffmpeg-static');
      if (src && fs.existsSync(src)) {
        fs.copyFileSync(src, local);
        fs.chmodSync(local, 0o755);
        if (await runVersion(local, name)) {
          console.log('[bootstrap] ffmpeg ready (ffmpeg-static package).');
          return local;
        }
        fs.rmSync(local, { force: true });
      }
    } catch { /* optional dep absent on panels — download below */ }
  }
  // 4. Download standalone build into ./bin.
  return downloadBinary(name);
}

function updateYtdlp() {
  const local = localPath('yt-dlp');
  if (!fs.existsSync(local)) return;
  // Fresh download is already latest; only self-update a day-old copy.
  try {
    if (Date.now() - fs.statSync(local).mtimeMs < DAY) return;
  } catch { return; }
  execFile(local, ['-U'], { timeout: 180_000 }, (err, stdout, stderr) => {
    if (err) return console.warn('[bootstrap] yt-dlp update check failed:',
      String(stderr || err.message).trim().split('\n').filter(Boolean).pop()?.slice(0, 120));
    const line = String(stdout).trim().split('\n').pop();
    if (line) console.log(`[bootstrap] yt-dlp: ${line}`);
  });
}

let inFlight = null;
let settled = null; // { ok: [...names], failed: [...names] } of the last finished run

/**
 * Ensure yt-dlp + ffmpeg + ffprobe. Safe to call repeatedly: concurrent
 * calls share one run, a fully-ok run is cached, and a run with failures
 * is retried by the next call (so .updatev can heal a bad first boot).
 * Resolves (never rejects) with { ok, failed } so startup never hangs on it.
 */
function ensureBinaries() {
  if (inFlight) return inFlight;
  if (settled && settled.failed.length === 0) return Promise.resolve(settled);
  fs.mkdirSync(BIN, { recursive: true });
  const parts = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  if (!parts.some((p) => path.resolve(p) === BIN)) {
    process.env.PATH = [BIN, ...parts].join(path.delimiter);
  }
  if (process.env.YTDLP_SKIP_DOWNLOAD === 'true') {
    settled = { ok: [], failed: ['yt-dlp', 'ffmpeg', 'ffprobe'] };
    return Promise.resolve(settled);
  }
  inFlight = (async () => {
    const names = ['yt-dlp', 'ffmpeg', 'ffprobe'];
    const results = await Promise.allSettled(names.map((n) => ensureOne(n)));
    const ok = names.filter((_, i) => results[i].status === 'fulfilled');
    const failed = names.filter((_, i) => results[i].status === 'rejected');
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        console.warn(`[bootstrap] ${names[i]} unavailable: ${r.reason.message}. ` +
          'Downloads/conversions needing it will fail until a restart or .updatev retries.');
      }
    });
    if (ok.includes('yt-dlp') && fs.existsSync(localPath('yt-dlp'))) {
      updateYtdlp();
      setInterval(updateYtdlp, DAY).unref();
    }
    settled = { ok, failed };
    inFlight = null;
    return settled;
  })();
  return inFlight;
}

/** Resolves when the current bootstrap run finishes (immediately if none). */
const binariesReady = () => inFlight || Promise.resolve(settled);

module.exports = {
  ensureBinaries,
  binariesReady,
  ytdlpReady: binariesReady,
  binaryPath,
  BIN,
  _test: { ytdlpAsset, ffmpegAsset, downloadUrl, systemPath },
};
