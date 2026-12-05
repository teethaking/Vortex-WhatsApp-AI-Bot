/**
 * Optional Postgres mirror (set DATABASE_URL). Hosts with no persistent disk (Heroku, Koyeb, Render free)
 * wipe session/ and data/ on every restart; this keeps the WhatsApp login and the bot's settings in a
 * database instead, so restarts never log you out or break encryption keys.
 * Files are pulled to disk before the bot starts, then changed files are pushed every few seconds.
 * NOTE: settings now live in session/data/ (on the session volume), so they are mirrored from there
 * and never deleted by the pull cleanup — the volume is their source of truth.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SYNC_MS = 10_000;

const sig = (st) => `${st.mtimeMs}:${st.size}`;

function createRemote(pool) {
  const known = new Map(); // rel path -> signature last pushed (or pulled)
  let running = null;
  let timer = null;

  const init = () => pool.query('CREATE TABLE IF NOT EXISTS vortex_files (path TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())');

  function listLocal() {
    const out = new Map();
    const addFile = (rel) => {
      try {
        const st = fs.statSync(path.join(ROOT, rel));
        if (!st.isFile()) return;
        out.set(rel, sig(st));
      } catch {
        /* vanished */
      }
    };
    // Walk session/ recursively: the login (creds.json, keys, nested key dirs)
    // and the settings in session/data/ all live under it.
    const walk = (dirRel) => {
      let entries;
      try {
        entries = fs.readdirSync(path.join(ROOT, dirRel));
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = dirRel ? `${dirRel}/${e}` : e;
        let st;
        try {
          st = fs.statSync(path.join(ROOT, rel));
        } catch {
          continue;
        }
        if (st.isDirectory()) walk(rel);
        else addFile(rel);
      }
    };
    walk('session');
    return out;
  }

  /** Database -> disk. Returns how many files were restored. */
  async function pull() {
    await init();
    const { rows } = await pool.query('SELECT path, data FROM vortex_files');
    if (!rows.length) return 0;
    const wanted = new Set(rows.map((r) => r.path));
    if (wanted.has('session/creds.json')) {
      for (const rel of listLocal().keys()) {
        // Never delete the settings folder — the volume is its source of truth.
        if (rel.startsWith('session/') && !rel.startsWith('session/data/') && !wanted.has(rel)) {
          fs.rmSync(path.join(ROOT, rel), { force: true });
        }
      }
    }
    let restored = 0;
    for (const r of rows) {
      const abs = path.join(ROOT, r.path);
      // The volume is the source of truth for files that exist locally — the
      // bot writes them live (which chats have the AI on, sudos, ...) and they
      // survive redeploys. Only restore a file from the database when the local
      // copy is missing (e.g. the volume was lost). Blindly overwriting would
      // clobber fresh settings with a stale database copy on every restart.
      if (fs.existsSync(abs)) continue;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, Buffer.from(r.data, 'base64'));
      restored++;
      // Only mark the files that actually came from the DB as known. A local
      // file that was kept (not overwritten) must stay unknown so the next
      // sync pushes it up instead of assuming it is already stored.
      try {
        known.set(r.path, sig(fs.statSync(abs)));
      } catch {
        /* vanished */
      }
    }
    return restored;
  }

  /** Disk -> database, only files that changed since the last push. */
  async function sync() {
    if (running) return running;
    running = (async () => {
      const local = listLocal();
      const changed = [...local].filter(([rel, s]) => known.get(rel) !== s);
      const removed = [...known.keys()].filter((rel) => !local.has(rel));
      for (let i = 0; i < changed.length; i += 40) {
        const batch = changed.slice(i, i + 40).flatMap(([rel]) => {
          try {
            return [[rel, fs.readFileSync(path.join(ROOT, rel)).toString('base64')]];
          } catch {
            return [];
          }
        });
        if (!batch.length) continue;
        const values = batch.map((_, n) => `($${n * 2 + 1}, $${n * 2 + 2})`).join(',');
        await pool.query(
          `INSERT INTO vortex_files (path, data) VALUES ${values} ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
          batch.flat()
        );
        for (const [rel] of batch) known.set(rel, local.get(rel));
      }
      if (removed.length) {
        await pool.query('DELETE FROM vortex_files WHERE path = ANY($1)', [removed]);
        for (const rel of removed) known.delete(rel);
      }
    })()
      .catch((e) => console.error('database sync failed:', e.message))
      .finally(() => {
        running = null;
      });
    return running;
  }

  function start() {
    if (timer) return;
    timer = setInterval(sync, SYNC_MS);
    timer.unref();
  }

  /** Forget the saved login (after being logged out) so the next start asks to link again. */
  async function wipeSession() {
    await pool.query("DELETE FROM vortex_files WHERE path LIKE 'session/%'");
  }

  return { pull, sync, start, flush: sync, wipeSession };
}

function fromEnv() {
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) return null;
  let Pool;
  try {
    ({ Pool } = require('pg'));
  } catch {
    console.error('DATABASE_URL is set but the "pg" package is missing. Run npm install.');
    return null;
  }
  const local = /localhost|127\.0\.0\.1|sslmode=disable/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 3 });
  pool.on('error', (e) => console.error('database error:', e.message));
  return createRemote(pool);
}

const noop = { pull: async () => 0, sync: async () => {}, start() {}, flush: async () => {}, wipeSession: async () => {} };
const active = fromEnv();

module.exports = { remote: active || noop, enabled: !!active, createRemote };
