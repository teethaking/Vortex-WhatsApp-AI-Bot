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


// Riri trigger matrix (Tee 2026-12-23): riri+tag/reply to Riri by
// owner/sudo triggers; owner/sudo replying to Riri without the name also
// triggers (continuity, groups + self-chat only - never a DM with another
// person); bare @owner (even by sudo) and non-privileged tag/reply without
// the name never do. Replying to the OWNER is not replying to Riri: the bot
// runs on Tee's number, so a quoted participant of the bot/owner number
// proves nothing - continuity needs a known Riri-sent stanzaId in the sent
// registry (ANTISOCIAL GC leak, 2026-12-23 09:50: Chijoke replied to Tee,
// never said "riri", Riri answered).
{
  const aiPlugin = require('../plugins/ai');
  const sent = require('../lib/sent');
  sent.add('RIRI_MSG_1'); // a message Riri actually sent
  const BOT = '2349067275925@s.whatsapp.net';
  const OWNER = '2349067275925@s.whatsapp.net'; // bot runs on Tee's number
  const OTHER_DM = '2348000000001@s.whatsapp.net'; // DM with another person
  const base = { isGroup: true, jid: '120363000000000000@g.us', sock: { user: { id: BOT, lid: '111@lid' } }, content: {}, quoted: null };
  const tag = (jid) => ({ content: { extendedTextMessage: { contextInfo: { mentionedJid: [jid] } } } });
  // Reply to a message from that participant, NOT known to be Riri-sent
  // (e.g. Tee's own message - participant is the bot/owner number).
  const replyTo = (participant) => ({ quoted: { participant, stanzaId: 'x1', message: { conversation: 'hi' } } });
  // Reply to an actual Riri-sent message.
  const replyToRiri = () => ({ quoted: { participant: BOT, stanzaId: 'RIRI_MSG_1', message: { conversation: 'hi' } } });
  const cases = [
    // [ctx extras, text, trigger, bypassAiOn]
    [{ isOwner: true, ...tag(BOT) }, 'riri good @2349067275925', true, true],
    [{ isOwner: true, ...tag(BOT) }, '@2349067275925 riri good', true, true],
    [{ isSudo: true, ...replyToRiri() }, 'riri good', true, true],
    [{ isSudo: true, ...replyTo(BOT) }, 'riri good', true, true], // name said: triggers anyway
    [{ isSudo: true, ...tag(BOT) }, 'riri good', true, true],
    [{ isOwner: true }, 'riri wassup', true, true],
    [{ isSudo: true, ...tag(OWNER) }, '@2349067275925 come here', false, false],
    [{ isSudo: true, ...tag(OWNER) }, 'good @2349067275925', false, false],
    [{}, 'riri hello', true, false], // anyone by name, still needs .ai on
    [{ ...tag(BOT) }, '@2349067275925 hello', false, false],
    [{ ...replyTo(BOT) }, 'good', false, false],
    [{ ...tag(OWNER) }, 'hello @2349067275925', false, false],
    [{ isSudo: true, ...replyTo('2348000000000@s.whatsapp.net') }, 'good', false, false],
    [{ isOwner: true }, 'hello riri', false, false],
    // Continuity: owner/sudo reply to a KNOWN Riri-sent message, no name.
    [{ isOwner: true, ...replyToRiri() }, 'nothing you', true, true],
    [{ isSudo: true, ...replyToRiri() }, 'my balls', true, true],
    [{ isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToRiri() }, 'nothing you', true, true], // self-chat
    [{ isSudo: true, isGroup: false, jid: BOT, ...replyToRiri() }, 'and then?', true, true], // DM with the bot itself
    // Reply to Tee's own (unknown) message is NOT replying to Riri - silent
    // for everyone without the name, owner/sudo included (ANTISOCIAL leak).
    [{ ...replyTo(OWNER) }, 'Oh, them use mental health nerf am', false, false], // Chijoke case
    [{ isSudo: true, ...replyTo(OWNER) }, 'good', false, false],
    [{ isOwner: true, ...replyTo(OWNER) }, 'nothing you', false, false],
    [{ ...replyToRiri() }, 'good', false, false], // non-privileged reply to Riri, no name
    // DM with another person: no reply-continuity, even replying to own/Riri message.
    [{ isOwner: true, isGroup: false, jid: OTHER_DM, fromMe: true, ...replyToRiri() }, 'first time but it didn\'t work', false, false],
    [{ isSudo: true, isGroup: false, jid: OTHER_DM, ...replyToRiri() }, 'and then?', false, false],
    [{ isOwner: true, isGroup: false, jid: OTHER_DM, fromMe: true }, 'riri what do you think', true, true], // explicit name still triggers
    [{ isGroup: false, jid: OTHER_DM, fromMe: false, ...replyToRiri() }, 'nothing you', false, false], // non-privileged DM reply
  ];
  for (const [extra, text, trigger, bypass] of cases) {
    const d = aiPlugin._triggerDecision({ ...base, ...extra }, text);
    assert.strictEqual(d.trigger, trigger, `trigger ${JSON.stringify(text)} ${JSON.stringify(extra)}`);
    assert.strictEqual(d.bypassAiOn, bypass, `bypass ${JSON.stringify(text)}`);
  }
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, isOwner: true, ...tag(BOT) }, 'riri good @2349067275925'), 'good');
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, isSudo: true, ...tag(OWNER) }, '@2349067275925 come'), null);
  // Continuity prompt is the whole reply text, incl. self-chat (fromMe).
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, isOwner: true, ...replyToRiri() }, 'nothing you'), 'nothing you');
  assert.strictEqual(
    aiPlugin._addressedPrompt({ ...base, isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToRiri() }, 'my balls'),
    'my balls'
  );
  assert.strictEqual(
    aiPlugin._addressedPrompt({ ...base, isOwner: true, isGroup: false, jid: OTHER_DM, fromMe: true, ...replyToRiri() }, 'first time'),
    null
  ); // other-person DM reply: silent, no interruption
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, ...replyToRiri() }, 'nothing you'), null); // non-privileged
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, ...replyTo(OWNER) }, 'I talk am'), null); // reply to Tee, no name
  assert.strictEqual(aiPlugin._addressedPrompt({ ...base, isSudo: true, ...replyTo(OWNER) }, 'good'), null); // sudo reply to Tee
  assert.strictEqual(
    aiPlugin._addressedPrompt({ ...base, isOwner: true, isGroup: false, jid: BOT, fromMe: true }, 'note to self'),
    null
  ); // self-chat, no reply, no name: silent
}

// One response per message (v3.0.1): redelivered messages are handled once,
// a typed command replies once, and a filter reply keeps Riri silent instead
// of stacking an AI answer on top (the "Feranmi is this photo AI?" double).
(async () => {
  const store = require('../lib/store');
  const sentMsgs = [];
  const sock = {
    user: { id: '2349067275925@s.whatsapp.net', lid: '111@lid' },
    sendMessage: async (jid, content) => { sentMsgs.push({ jid, content }); return { key: { id: `out${sentMsgs.length}` } }; },
    sendPresenceUpdate: async () => {},
    groupMetadata: async () => ({ subject: 'test', participants: [] }),
  };
  const G = '120363999999999999@g.us';
  const mk = (id, text) => ({
    key: { remoteJid: G, id, participant: '2348000000002@s.whatsapp.net', fromMe: false },
    pushName: 'Tester',
    message: { conversation: text },
  });

  await handler.handle(sock, mk('dup1', '.roast'));
  await handler.handle(sock, mk('dup1', '.roast')); // WhatsApp redelivery
  assert.strictEqual(sentMsgs.length, 1, `.roast redelivered must reply once, got ${sentMsgs.length}`);

  store.db.groupCfg[G] = { filters: { hello: 'filter says hi' } };
  store.db.aiChats[G] = true; // Riri would answer "riri hello" if not gated
  try {
    await handler.handle(sock, mk('dup2', 'riri hello'));
  } finally {
    delete store.db.groupCfg[G];
    delete store.db.aiChats[G];
  }
  assert.strictEqual(sentMsgs.length, 2, `filter + Riri must be one reply, got ${sentMsgs.length - 1}`);
  assert.strictEqual(sentMsgs[1].content.text, 'filter says hi');

  console.log(`smoke ok: ${cmds.length} commands, ${names.size} names`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
