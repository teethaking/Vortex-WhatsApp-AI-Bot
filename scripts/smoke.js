// Loads every plugin without connecting to WhatsApp, so broken installs or bad plugins fail CI.
process.env.YTDLP_SKIP_DOWNLOAD = 'true';
const assert = require('assert');

const handler = require('../lib/handler');
handler.loadPlugins();

const cmds = [...handler.commands];
const names = new Map();
const clashes = [];
for (const c of cmds) {
  for (const n of [c.name, ...(c.aliases || [])]) {
    if (names.has(n) && names.get(n) !== c.name) clashes.push(`${n} (${names.get(n)} vs ${c.name})`);
    names.set(n, c.name);
  }
  assert.strictEqual(typeof c.run, 'function', `${c.name} has no run()`);
  assert.ok(c.desc, `${c.name} has no description`);
}

const expected = ['menu', 'play', 'playdoc', 'yts', 'lyrics', 'sticker', 'dl', 'audio', 'tts', 'vv', 'save', 'kick', 'games', 'update'];
const missing = expected.filter((n) => !names.has(n));
assert.deepStrictEqual(missing, [], `missing commands: ${missing.join(', ')}`);
assert.deepStrictEqual(clashes, [], `command names used twice: ${clashes.join(', ')}`);

// .dl fallback chain: expired cookies must not be the end of the road.
const { attempts, isBlockError, explain } = require('../lib/ytdlp');
const yt = attempts(['https://www.youtube.com/watch?v=dQw4w9WgXcQ']).map((a) => a.label);
assert.ok(yt.includes('youtube:android_vr') && yt.includes('youtube:tv'), `youtube fallbacks missing: ${yt}`);
const ig = attempts(['https://www.instagram.com/reel/abc/']).map((a) => a.label);
assert.ok(ig.includes('instagram:mobile-ua'), `instagram fallback missing: ${ig}`);
assert.ok(isBlockError(new Error("Sign in to confirm you're not a bot")), 'bot check should retry');
assert.ok(isBlockError(new Error('HTTP Error 403: Forbidden')), '403 should retry');
assert.ok(!isBlockError(new Error('Video unavailable')), 'unavailable must fail fast');
assert.ok(!isBlockError(new Error('Private video')), 'private must fail fast');
assert.match(explain(new Error('login required')), /blocking this server/);

require('../lib/sticker');
require('../lib/music');
require('../lib/updates');

console.log(`smoke ok: ${cmds.length} commands, ${names.size} names`);
process.exit(0);
