const fs = require('fs');
const path = require('path');

/**
 * Disk janitor (v3.2.8, ENOSPC seen live on Spaceify 2026-12-30):
 * free panels give ~3.5GB total. node_modules + ./bin (~192MB) are fixed
 * costs; what grows without bound is caches: song cache (was 500MB cap),
 * view-once copies (count-capped only, up to ~1.2GB), anti-delete media
 * (count-capped only, up to ~2GB) and tmp downloads leaked by crashes.
 * This prunes ONLY an allowlist of cache/tmp paths, oldest first, to byte
 * caps. It never touches session/ (login + settings db.json + menu),
 * .env, cookies.txt, code or node_modules — the one exception is the
 * songcache folder inside session/data, which is pure cache.
 */

const ROOT = path.join(__dirname, '..');
const MB = 1024 * 1024;
const envMb = (name, dflt) => Math.max(0, Number(process.env[name]) || dflt) * MB;

const isEnospc = (e) => e?.code === 'ENOSPC' || /enospc|no space left/i.test(String(e?.message || e));

function listFiles(dir) {
  const out = [];
  let names;
  try { names = fs.readdirSync(dir); } catch { return out; }
  for (const name of names) {
    const p = path.join(dir, name);
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) out.push(...listFiles(p));
      else out.push({ p, size: st.size, mtime: st.mtimeMs });
    } catch { /* raced away */ }
  }
  return out;
}

const dirBytes = (dir) => listFiles(dir).reduce((s, f) => s + f.size, 0);

/** Delete oldest files in dir until under cap and none older than maxAgeMs. */
function pruneDir(dir, { capBytes, maxAgeMs, now = Date.now(), keep = () => false }) {
  let freed = 0;
  const files = listFiles(dir).filter((f) => !keep(f.p)).sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((s, f) => s + f.size, 0);
  for (const f of files) {
    if (total <= capBytes && now - f.mtime <= maxAgeMs) break;
    try { fs.rmSync(f.p, { force: true }); freed += f.size; total -= f.size; } catch { /* in use */ }
  }
  return freed;
}

/**
 * Prune every cache. aggressive (after ENOSPC / disk nearly full) uses
 * much smaller caps and ages. Returns { freed, free, parts } in bytes.
 * root is injectable for tests; production always uses the bot folder.
 */
function cleanup({ aggressive = false, root = ROOT, now = Date.now() } = {}) {
  const H = 3600_000;
  const parts = {};
  const run = (label, dir, opts) => { parts[label] = pruneDir(dir, { now, ...opts }); };

  // tmp: downloads/conversions/stickers/anti-delete media. Normal files
  // live minutes; anything hours old is a crash leak. tmp/update is the
  // .update tarball workdir — only stale leftovers (a live update is <1h).
  run('tmp', path.join(root, 'tmp'), aggressive
    ? { capBytes: envMb('TMP_MB', 100), maxAgeMs: 15 * 60_000 }
    : { capBytes: envMb('TMP_MB', 300), maxAgeMs: 6 * H });
  // Song cache: pure cache, LRU by mtime (music.js touches on hit).
  run('songcache', path.join(root, 'session', 'data', 'songcache'), aggressive
    ? { capBytes: 50 * MB, maxAgeMs: 7 * 24 * H }
    : { capBytes: envMb('SONG_CACHE_MB', 150), maxAgeMs: 30 * 24 * H });
  // View-once copies: keep index.json, prune media oldest first.
  run('viewonce', path.join(root, 'data', 'vo'), aggressive
    ? { capBytes: 50 * MB, maxAgeMs: 24 * H, keep: (p) => path.basename(p) === 'index.json' }
    : { capBytes: envMb('VO_CACHE_MB', 150), maxAgeMs: 24 * H, keep: (p) => path.basename(p) === 'index.json' });
  // Message cache tmp leftovers + stray logs in bot root / data.
  for (const f of listFiles(path.join(root, 'data'))) {
    if (f.p.endsWith('.tmp') && now - f.mtime > H) {
      try { fs.rmSync(f.p, { force: true }); parts.data = (parts.data || 0) + f.size; } catch { /* ignore */ }
    }
  }
  try {
    for (const name of fs.readdirSync(root)) {
      if (!/\.log(\.\d+)?$/.test(name)) continue;
      const p = path.join(root, name);
      const st = fs.statSync(p);
      if (aggressive || st.size > 20 * MB || now - st.mtimeMs > 7 * 24 * H) {
        fs.rmSync(p, { force: true });
        parts.logs = (parts.logs || 0) + st.size;
      }
    }
  } catch { /* no logs */ }
  // bin: only partial downloads / stale variants, never a working binary.
  try {
    const bin = process.env.VORTEX_BIN_DIR ? path.resolve(process.env.VORTEX_BIN_DIR) : path.join(root, 'bin');
    for (const name of fs.readdirSync(bin)) {
      if (!/\.(part|old|tmp)$/.test(name)) continue;
      const p = path.join(bin, name);
      const st = fs.statSync(p);
      if (aggressive || now - st.mtimeMs > H) {
        fs.rmSync(p, { force: true });
        parts.bin = (parts.bin || 0) + st.size;
      }
    }
  } catch { /* no bin yet */ }

  const freed = Object.values(parts).reduce((s, n) => s + n, 0);
  return { freed, free: diskFree(root), parts };
}

function diskFree(root = ROOT) {
  try {
    const st = fs.statfsSync(root);
    return Number(st.bavail) * Number(st.bsize);
  } catch { return null; }
}

const fmtMb = (bytes) => bytes == null ? 'unknown'
  : bytes >= 1024 * MB ? `${(bytes / 1024 / MB).toFixed(2)}GB` : `${Math.round(bytes / MB)}MB`;

/** Probe real writability: panel quotas are invisible to statfs (host
 * free can read 18GB while the bot folder quota is full, seen live
 * 2026-12-30), so write+delete a small file in tmp to prove headroom. */
function writeProbe(root = ROOT, bytes = 4 * MB) {
  const f = path.join(root, 'tmp', `.disk-probe-${process.pid}`);
  try {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(bytes, 1));
    fs.rmSync(f, { force: true });
    return true;
  } catch {
    try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
    return false;
  }
}

/** Sizes for .updatev: host free (NOT panel quota) + cache/session sizes. */
function diskReport(root = ROOT) {
  const { freed, free } = cleanup({ root });
  const sizes = {
    tmp: dirBytes(path.join(root, 'tmp')),
    songcache: dirBytes(path.join(root, 'session', 'data', 'songcache')),
    viewonce: dirBytes(path.join(root, 'data', 'vo')),
    session: dirBytes(path.join(root, 'session')),
    bin: dirBytes(process.env.VORTEX_BIN_DIR ? path.resolve(process.env.VORTEX_BIN_DIR) : path.join(root, 'bin')),
  };
  const writable = writeProbe(root);
  const low = !writable || (free != null && free < 300 * MB);
  return {
    free, freed, sizes, low, writable,
    line: `disk host ${fmtMb(free)} free (panel quota may be lower) · writable ${writable ? 'yes' : 'NO ⚠️'} · session ${fmtMb(sizes.session)} · tmp ${fmtMb(sizes.tmp)} · songs ${fmtMb(sizes.songcache)} · view-once ${fmtMb(sizes.viewonce)} · bin ${fmtMb(sizes.bin)}${freed ? ` · cleaned ${fmtMb(freed)}` : ''}`,
  };
}

/**
 * Run fn; on ENOSPC, aggressive-cleanup once and retry once. If it still
 * fails, throw a clean discreet error (never the raw ENOSPC dump).
 */
async function withDiskRetry(fn) {
  try {
    return await fn();
  } catch (e) {
    if (!isEnospc(e) || e.partsSent) throw e; // parts already sent: a retry would duplicate them
    const { freed, free } = cleanup({ aggressive: true });
    console.warn(`[disk] ENOSPC — aggressive cleanup freed ${fmtMb(freed)}, ${fmtMb(free)} free, retrying once`);
    try {
      return await fn();
    } catch (e2) {
      if (!isEnospc(e2)) throw e2;
      const err = new Error('Server storage quota hit — caches cleaned, but that file is still too big to store here. Try a shorter video.');
      err.code = 'ENOSPC';
      throw err;
    }
  }
}

let janitor = null;
/** Startup + hourly cleanup; aggressive when free space gets low. */
function startJanitor() {
  if (janitor) return janitor;
  const sweep = () => {
    try {
      const free = diskFree();
      const aggressive = free != null && free < 400 * MB;
      const { freed, free: after } = cleanup({ aggressive });
      if (freed || aggressive) console.log(`[disk] cleanup${aggressive ? ' (aggressive, low space)' : ''} freed ${fmtMb(freed)}, ${fmtMb(after)} free`);
    } catch (e) { console.warn('[disk] cleanup failed:', e.message); }
  };
  sweep();
  janitor = setInterval(sweep, 3600_000);
  janitor.unref();
  return janitor;
}

module.exports = { cleanup, diskFree, diskReport, writeProbe, withDiskRetry, startJanitor, isEnospc, fmtMb, _test: { pruneDir, dirBytes } };
