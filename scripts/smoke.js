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

// .play/.dl fallback chain (v3.0.2): default(+cookies) -> tv -> mweb ->
// cookies+tv -> no-cookie default. android_vr (403 without a PO token) and
// ios (no formats) are dead rungs and must stay out.
const { attempts, isBlockError, explain } = require('../lib/ytdlp');
const yt = attempts(['https://www.youtube.com/watch?v=dQw4w9WgXcQ']).map((a) => a.label);
assert.ok(yt.includes('youtube:tv') && yt.includes('youtube:mweb'), `youtube fallbacks missing: ${yt}`);
assert.ok(!yt.some((l) => l.includes('android_vr') || l.includes(':ios')), `dead rungs back in chain: ${yt}`);
assert.ok(yt.indexOf('youtube:tv') < yt.indexOf('youtube:mweb'), `tv must come before mweb: ${yt}`);
if (yt.includes('no-cookies')) {
  assert.strictEqual(yt[0], 'cookies', `cookies rung first: ${yt}`);
  assert.ok(yt.includes('cookies+youtube:tv'), `cookies+tv rung missing: ${yt}`);
  assert.strictEqual(yt[yt.length - 1], 'no-cookies', `no-cookie default last: ${yt}`);
}
const ig = attempts(['https://www.instagram.com/reel/abc/']).map((a) => a.label);
assert.ok(ig.includes('instagram:mobile-ua'), `instagram fallback missing: ${ig}`);
assert.ok(isBlockError(new Error("Sign in to confirm you're not a bot")), 'bot check should retry');
assert.ok(isBlockError(new Error('HTTP Error 403: Forbidden')), '403 should retry');
assert.ok(isBlockError(Object.assign(new Error('killed'), { killed: true })), 'rung timeout should retry');
assert.ok(!isBlockError(new Error('Video unavailable')), 'unavailable must fail fast');
assert.ok(!isBlockError(new Error('Private video')), 'private must fail fast');
assert.match(explain(new Error('login required')), /blocking this server/);

require('../lib/sticker');
require('../lib/updates');

// .play song cache (v3.0.2): keyed by video ID, LRU eviction over the cap.
{
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const music = require('../lib/music');
  assert.strictEqual(music.videoIdOf('https://www.youtube.com/watch?v=YyLcazUAdqc'), 'YyLcazUAdqc');
  assert.strictEqual(music.videoIdOf('https://youtu.be/YyLcazUAdqc?t=3'), 'YyLcazUAdqc');
  assert.strictEqual(music.videoIdOf('https://soundcloud.com/x/y'), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-songcache-'));
  const src = path.join(dir, 'src.mp3');
  fs.writeFileSync(src, Buffer.alloc(1024, 1));
  music.cachePut('AAAAAAAAAAA', { title: 'Song A', uploader: 'U', file: src }, dir);
  const hit = music.cacheGet('AAAAAAAAAAA', dir);
  assert.ok(hit && hit.title === 'Song A' && fs.existsSync(hit.file), 'cache hit must return a copy');
  fs.unlinkSync(hit.file);
  assert.ok(fs.existsSync(path.join(dir, 'AAAAAAAAAAA.mp3')), 'deleting the copy must keep the cache');
  assert.strictEqual(music.cacheGet('BBBBBBBBBBB', dir), null, 'cache miss must be null');
  // LRU: B is older than A, cap fits only one -> B evicted, A kept.
  music.cachePut('BBBBBBBBBBB', { title: 'Song B', uploader: 'U', file: src }, dir);
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(dir, 'BBBBBBBBBBB.mp3'), old, old);
  music.evictCache(dir, 1024);
  assert.ok(!fs.existsSync(path.join(dir, 'BBBBBBBBBBB.mp3')), 'oldest cache entry must evict first');
  assert.ok(fs.existsSync(path.join(dir, 'AAAAAAAAAAA.mp3')), 'newest cache entry must survive');
  fs.rmSync(dir, { recursive: true, force: true });
}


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
  sent.addRiri('RIRI_MSG_1'); // a message Riri actually sent
  sent.add('BOARD_MSG_1'); // a bot message that is NOT Riri (game board/menu)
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
  // Reply to a bot-sent game board (known bot message, not Riri-sent).
  const replyToBoard = () => ({ quoted: { participant: BOT, stanzaId: 'BOARD_MSG_1', message: { imageMessage: { caption: 'Word Grid' } } } });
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
    // Quoting a bot-sent game board is NOT replying to Riri (2027-01-02:
    // grid guesses "rise"/"run" quoted the board in self-chat, Riri answered).
    [{ isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToBoard() }, 'rise', false, false],
    [{ isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToBoard() }, 'run', false, false],
    [{ isOwner: true, ...replyToBoard() }, 'rise', false, false], // group board quote
    [{ isSudo: true, ...replyToBoard() }, 'run', false, false],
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
  assert.strictEqual(
    aiPlugin._addressedPrompt({ ...base, isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToBoard() }, 'rise'),
    null
  ); // quoting the grid board with a guess: silent

  // Mid-game (any game active in the chat): plain guesses never spawn Riri -
  // no continuity even quoting her own message, no DM answer-everything.
  // Only explicit "riri ..." (or .ask, a command) gets through.
  const { active: activeGames } = require('../lib/games/engine');
  const gameChats = [base.jid, BOT, OTHER_DM];
  try {
    for (const jid of gameChats) activeGames.set(jid, { over: false });
    const selfCtx = { ...base, isOwner: true, isGroup: false, jid: BOT, fromMe: true };
    for (const guess of ['rise', 'run']) {
      assert.strictEqual(aiPlugin._triggerDecision({ ...selfCtx, ...replyToBoard() }, guess).trigger, false, `grid guess ${guess} must not trigger`);
      assert.strictEqual(aiPlugin._addressedPrompt({ ...selfCtx, ...replyToBoard() }, guess), null, `grid guess ${guess} must not prompt`);
      assert.strictEqual(aiPlugin._triggerDecision({ ...selfCtx, ...replyToRiri() }, guess).continuity, false, 'no continuity mid-game');
      assert.strictEqual(aiPlugin._addressedPrompt({ ...selfCtx, ...replyToRiri() }, guess), null, 'no continuity prompt mid-game');
      assert.strictEqual(aiPlugin._triggerDecision({ ...base, isOwner: true, ...replyToRiri() }, guess).trigger, false, 'group guess must not trigger');
      // DM with another person, .ai on would answer everything - not mid-game.
      assert.strictEqual(
        aiPlugin._addressedPrompt({ ...base, isGroup: false, jid: OTHER_DM, fromMe: false }, guess),
        null,
        'DM guess must not prompt mid-game'
      );
    }
    // Explicit name still spawns her mid-game, everywhere.
    assert.strictEqual(aiPlugin._triggerDecision(selfCtx, 'riri rise').trigger, true, 'explicit riri mid-game');
    assert.strictEqual(aiPlugin._addressedPrompt(selfCtx, 'riri rise'), 'rise');
    assert.strictEqual(aiPlugin._triggerDecision({ ...base, isOwner: true }, 'riri run').trigger, true, 'explicit riri in group mid-game');
    assert.strictEqual(
      aiPlugin._addressedPrompt({ ...base, isGroup: false, jid: OTHER_DM, fromMe: false }, 'riri run'),
      'run',
      'explicit riri in DM mid-game'
    );
  } finally {
    for (const jid of gameChats) activeGames.delete(jid);
  }
  // Game over: continuity works again.
  assert.strictEqual(
    aiPlugin._triggerDecision({ ...base, isOwner: true, isGroup: false, jid: BOT, fromMe: true, ...replyToRiri() }, 'nothing you').continuity,
    true,
    'continuity returns after the game'
  );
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
  const mk = (id, text, key = {}) => ({
    key: { remoteJid: G, id, participant: '2348000000002@s.whatsapp.net', fromMe: false, ...key },
    pushName: 'Tester',
    message: { conversation: text },
  });

  // These one-reply cases are a non-sudo user, so they run in public mode.
  // (Private mode silence for the same user is asserted below.)
  const prevMode = store.db.mode;
  store.db.mode = 'public';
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

  // Private mode (v3.0.3, Dec 24 leak): a non-owner/non-sudo user gets
  // total silence - group commands (.mute/.kick used to slip through a
  // group-command exemption and answer "make me a group admin first"),
  // public:true commands, owner commands, filters and Riri, in groups
  // and DMs. Owner and sudo still work; public mode above is unchanged.
  store.db.mode = 'private';
  store.db.groupCfg[G] = { filters: { hello: 'filter says hi' } };
  store.db.aiChats[G] = true;
  const STRANGER_DM = { remoteJid: '2348000000002@s.whatsapp.net', participant: undefined };
  try {
    for (const [id, text, key] of [
      ['priv1', '.mute', {}],
      ['priv2', '.kick', {}],
      ['priv3', '.roast', {}], // public: true
      ['priv4', '.mode', {}], // owner command: no "owner only" reply either
      ['priv5', 'riri hello', {}], // filter + AI both stay silent
      ['priv6', '.roast', STRANGER_DM],
      ['priv7', 'riri hello', STRANGER_DM],
      ['priv8', '.alive', STRANGER_DM],
    ]) {
      const before = sentMsgs.length;
      await handler.handle(sock, mk(id, text, key));
      assert.strictEqual(sentMsgs.length, before, `private mode must stay silent for stranger: ${text} (${id})`);
    }

    // Sudo still gets answers in private mode.
    store.db.sudo.push('2348000000003');
    try {
      const before = sentMsgs.length;
      await handler.handle(sock, mk('priv9', '.roast', { participant: '2348000000003@s.whatsapp.net' }));
      assert.strictEqual(sentMsgs.length, before + 1, 'sudo must still work in private mode');
    } finally {
      store.db.sudo = store.db.sudo.filter((n) => n !== '2348000000003');
    }

    // Owner (own phone, fromMe) still gets answers in private mode.
    const before = sentMsgs.length;
    await handler.handle(sock, mk('priv10', '.roast', { participant: undefined, fromMe: true }));
    assert.strictEqual(sentMsgs.length, before + 1, 'owner must still work in private mode');
  } finally {
    delete store.db.groupCfg[G];
    delete store.db.aiChats[G];
    store.db.mode = prevMode;
  }

  // 2027-01-02 GC report: Word Grid running in a group, people typed words
  // and the bot never responded (and never deleted the guess). Root cause:
  // private mode silenced every non-sudo guess. Now anyone in the chat may
  // join/play a RUNNING game (guesses, .join, game command status), sudo or
  // not - while starting a game and everything else stay owner/sudo in
  // private mode. Sender may also arrive as an @lid id + participantAlt.
  {
    const { active: activeGames } = require('../lib/games/engine');
    store.db.mode = 'private';
    store.db.aiChats[G] = true; // Riri must still stay silent for strangers
    const stranger = { participant: '998877665544@lid', participantAlt: '2348000000002@s.whatsapp.net' };
    try {
      // No game running: a stranger still cannot start one in private mode.
      let before = sentMsgs.length;
      await handler.handle(sock, mk('gcgrid0', '.grid', stranger));
      assert.strictEqual(sentMsgs.length, before, 'stranger must not start a game in private mode');
      assert.ok(!activeGames.get(G), 'no game started by stranger');

      // Owner starts the grid in the GC.
      await handler.handle(sock, mk('gcgrid1', '.grid', { participant: undefined, fromMe: true }));
      const g = activeGames.get(G);
      assert.ok(g && g.mod.id === 'grid', 'grid running in GC');
      const answer = g.placed[0].word;

      // Non-sudo @lid guess of a hidden word claims it: found message +
      // board repost, guess deleted, score/mention under the phone number.
      before = sentMsgs.length;
      await handler.handle(sock, mk('gcgrid2', answer.toUpperCase() + '!', stranger));
      const claimMsgs = sentMsgs.slice(before);
      assert.ok(
        claimMsgs.some((m) => (m.content.text || '').includes('found') && m.content.text.includes(answer.toUpperCase())),
        'non-sudo guess must claim the word'
      );
      assert.ok(
        claimMsgs.some((m) => m.content.delete && m.content.delete.id === 'gcgrid2'),
        'claimed guess must be deleted in the GC'
      );
      assert.ok(
        claimMsgs.some((m) => (m.content.mentions || []).includes('2348000000002@s.whatsapp.net')),
        'mention must use the phone jid from participantAlt, not the @lid'
      );
      assert.strictEqual(store.db.gameScores[G]['2348000000002'].points, 10, 'score under phone number');

      // Wrong guess from a stranger: silence, no delete (normal chat).
      before = sentMsgs.length;
      await handler.handle(sock, mk('gcgrid3', 'zzzzzz', stranger));
      assert.strictEqual(sentMsgs.length, before, 'wrong guess stays silent');

      // Stranger .grid / .join while running get an answer, not silence.
      before = sentMsgs.length;
      await handler.handle(sock, mk('gcgrid4', '.grid', stranger));
      assert.ok(sentMsgs.length > before, 'stranger .grid during game must answer (already running)');
      before = sentMsgs.length;
      await handler.handle(sock, mk('gcgrid5', '.join', stranger));
      assert.ok(
        sentMsgs.slice(before).some((m) => (m.content.text || '').includes('already in')),
        'stranger .join during open game must answer'
      );

      // Everything else stays private-silent for the stranger mid-game.
      for (const [id, text] of [['gcgrid6', '.roast'], ['gcgrid7', 'riri hello'], ['gcgrid8', '.mute']]) {
        before = sentMsgs.length;
        await handler.handle(sock, mk(id, text, stranger));
        assert.strictEqual(sentMsgs.length, before, `private mode still silent mid-game: ${text}`);
      }
      await handler.handle(sock, mk('gcgrid9', '.endgame', { participant: undefined, fromMe: true }));
      assert.ok(!activeGames.get(G), 'grid cleaned up');

      // Word Chain lobby: non-sudo can .join a running game in private mode.
      await handler.handle(sock, mk('gcwcg1', '.wcg', { participant: undefined, fromMe: true }));
      const wcg = activeGames.get(G);
      assert.ok(wcg && wcg.mod.id === 'wcg', 'wcg lobby open');
      before = sentMsgs.length;
      await handler.handle(sock, mk('gcwcg2', '.join', stranger));
      assert.ok(
        sentMsgs.slice(before).some((m) => (m.content.text || '').includes('joined')),
        'non-sudo must join wcg lobby in private mode'
      );
      assert.ok(wcg.players.has('2348000000002@s.whatsapp.net'), 'wcg player keyed by phone jid');
      await handler.handle(sock, mk('gcwcg3', '.endgame', { participant: undefined, fromMe: true }));
      assert.ok(!activeGames.get(G), 'wcg cleaned up');
    } finally {
      delete store.db.aiChats[G];
      delete store.db.gameScores[G];
      store.db.mode = prevMode;
      const g = activeGames.get(G);
      if (g) g.end();
    }
  }

  // Exact 2027-01-02 screenshot: self-chat Word Grid, guesses "rise"/"run"
  // quoting the board. Riri answered both unspawned (board quote counted as
  // reply-continuity). Wrong guesses must stay totally silent, even with
  // .ai on in the self-chat.
  {
    const { active: activeGames } = require('../lib/games/engine');
    const sentReg = require('../lib/sent');
    const SELF = '2349067275925@s.whatsapp.net';
    const selfMsg = (id, text, quotedId) => ({
      key: { remoteJid: SELF, id, fromMe: true },
      pushName: 'Tee',
      message: quotedId
        ? { extendedTextMessage: { text, contextInfo: { stanzaId: quotedId, participant: SELF, quotedMessage: { imageMessage: { caption: 'Word Grid' } } } } }
        : { conversation: text },
    });
    store.db.aiChats[SELF] = true;
    try {
      let boardId = null;
      for (let attempt = 0; attempt < 20 && !boardId; attempt++) {
        await handler.handle(sock, selfMsg(`grid-start-${attempt}`, '.grid'));
        const g = activeGames.get(SELF);
        assert.ok(g && g.mod.id === 'grid', 'grid must start in self-chat');
        if (g.placed.some((p) => ['rise', 'run'].includes(p.word))) {
          await handler.handle(sock, selfMsg(`grid-end-${attempt}`, '.endgame'));
          continue; // rise/run must be wrong guesses for this test
        }
        boardId = `out${sentMsgs.length}`; // fake sock id of the board message
        sentReg.add(boardId); // app.js tags every bot send; board is not Riri
      }
      assert.ok(boardId, 'could not build a grid without rise/run placed');
      const before = sentMsgs.length;
      await handler.handle(sock, selfMsg('grid-guess-rise', 'rise', boardId));
      await handler.handle(sock, selfMsg('grid-guess-run', 'run', boardId));
      assert.strictEqual(sentMsgs.length, before, 'grid guesses rise/run must not spawn Riri (or anything)');
      await handler.handle(sock, selfMsg('grid-end-final', '.endgame'));
      assert.ok(!activeGames.get(SELF), 'grid cleaned up');
    } finally {
      delete store.db.aiChats[SELF];
      const g = activeGames.get(SELF);
      if (g) g.end();
    }
  }

  // .play proxy fallback (v3.0.4): unconfigured proxy must fail cleanly so
  // fetchSong falls through to SoundCloud instead of hanging or crashing.
  {
    const music = require('../lib/music');
    const prevUrl = process.env.PLAY_PROXY_URL;
    delete process.env.PLAY_PROXY_URL;
    if (!music.proxyUrl()) {
      await assert.rejects(() => music.proxyFetch({ query: 'test' }), /not configured/);
    }
    if (prevUrl !== undefined) process.env.PLAY_PROXY_URL = prevUrl;
  }

  // SoundCloud fallback matching (v3.0.8): the raw YouTube title as a
  // SoundCloud query returns the wrong song first (Dec 27: "Wizkid - Fever
  // (Official Video)" -> Lil Poppa), so queries are cleaned and candidates
  // scored; remix/live variants lose to the original unless asked for.
  {
    const music = require('../lib/music');
    assert.deepStrictEqual(music.parseSong('Wizkid - Fever (Official Video)'), { artist: 'Wizkid', title: 'Fever' });
    assert.deepStrictEqual(music.parseSong('fever by wizkid'), { artist: 'wizkid', title: 'fever' });
    assert.strictEqual(music.scQueries({ artist: 'Wizkid', title: 'Fever', raw: 'fever by wizkid' })[0], 'Wizkid Fever');
    const want = { artist: 'Wizkid', title: 'Fever', raw: 'fever by wizkid' };
    const good = music.scoreCandidate(want, { title: 'Fever', uploader: 'WizKid', seconds: 252 }, 238);
    const wrong = music.scoreCandidate(want, { title: 'Lil Poppa - Oxy Fever (Official Music Video)', uploader: 'xyr', seconds: 169 }, 238);
    const slowed = music.scoreCandidate(want, { title: 'wizkid - fever (slowed edit)', uploader: 'mattyicedt', seconds: 277 }, 238);
    assert.ok(good > 3 && wrong === -Infinity && slowed < good, 'soundcloud scoring must pick the original, reject the wrong song');
    const rema = music.scoreCandidate({ artist: 'Rema', title: 'Calm Down', raw: 'calm down rema' }, { title: 'Calm Down', uploader: 'heisrema', seconds: 220 }, 239);
    assert.ok(rema > 2, 'uploader containing the artist name must count');
  }

  // Strict Spotify matching (v3.0.9): exact title + primary artist +
  // duration, variants hard-rejected. The loose scorer let a wrong artist
  // through on long titles and still sent sped-up/cover copies.
  {
    const music = require('../lib/music');
    const want = { artist: 'Rema', title: 'Calm Down', raw: 'calm down' };
    assert.ok(music.spotifyScore(want, { title: 'Calm Down', fullTitle: 'Rema - Calm Down', uploader: 'Rema', seconds: 220 }, 239) > 0, 'exact spotify track must pass');
    assert.strictEqual(music.spotifyScore(want, { title: 'Calm Down', fullTitle: 'Someone - Calm Down', uploader: 'Someone Else', seconds: 220 }, 239), -Infinity, 'same title, wrong artist must not pass');
    assert.strictEqual(music.spotifyScore(want, { title: 'Calm Down', fullTitle: 'Rema - Calm Down (Sped Up)', uploader: 'Rema', seconds: 180 }, 239), -Infinity, 'sped-up variant must not pass');
    assert.strictEqual(music.spotifyScore(want, { title: 'Calm Down', fullTitle: 'Rema - Calm Down (Karaoke Version)', uploader: 'Rema', seconds: 220 }, 239), -Infinity, 'karaoke variant must not pass');
    const fever = { artist: 'Wizkid', title: 'Fever', raw: 'wizkid fever' };
    assert.strictEqual(music.spotifyScore(fever, { title: 'Fever Dream', fullTitle: 'Wizkid - Fever Dream', uploader: 'Wizkid', seconds: 252 }, 254), -Infinity, 'longer different title must not pass');
    assert.ok(music.spotifyScore({ artist: 'Wizkid', title: 'Essence', raw: 'essence' }, { title: 'Essence', fullTitle: 'Wizkid - Essence (feat. Tems)', uploader: 'Wizkid', seconds: 249 }, 249) > 0, 'feat. tail must not block the real track');
    const essenceOrig = music.spotifyScore({ artist: 'Wizkid', title: 'Essence', raw: 'essence' }, { title: 'Essence', fullTitle: 'Wizkid - Essence (feat. Tems)', uploader: 'Wizkid', seconds: 249 }, 265);
    const essenceBieber = music.spotifyScore({ artist: 'Wizkid', title: 'Essence', raw: 'essence' }, { title: 'Essence', fullTitle: 'Wizkid - Essence (feat. Justin Bieber & Tems)', uploader: 'Wizkid', seconds: 263 }, 265);
    assert.ok(essenceOrig > essenceBieber, 'unasked featured version must lose to the original');
    assert.strictEqual(music.spotifyScore(fever, { title: 'Fever', fullTitle: 'Wizkid - Fever', uploader: 'Wizkid', seconds: 150 }, 254), -Infinity, 'duration far from the youtube hit must not pass');
    assert.ok(music.spotifyScore({ artist: 'Asake', title: 'Lonely At The Top', raw: 'asake lonely at the top' }, { title: 'Lonely At The Top', fullTitle: 'Asake - Lonely At The Top', uploader: 'Asake', seconds: 158 }, 204) > 0, 'long music-video intro must not block the real track');
  }

  // .dl error hygiene (v3.1.0): raw yt-dlp dumps must never reach chat.
  {
    const { explain, isBlockError } = require('../lib/ytdlp');
    const raw = 'ERROR: [TikTok] 7714773635268939016: Video not available, status code 10231; please report this issue on https://github.com/yt-dlp/yt-dlp/issues?q= , filling out the appropriate issue template. Confirm you are on the latest version using yt-dlp -U';
    const clean = explain(new Error(raw));
    assert.ok(!/github|report this issue|yt-dlp -U/i.test(clean), 'explain must strip the raw yt-dlp dump');
    assert.ok(isBlockError(new Error(raw)), 'tiktok 10231 must retry the next rung, not fail fast');
    assert.ok(!/github/i.test(explain(new Error('ERROR: [Instagram] x: Instagram sent an empty media response. See https://github.com/yt-dlp/yt-dlp/wiki/FAQ'))), 'instagram dump must be cleaned');
    const { isTikTok } = require('../lib/actions');
    assert.ok(isTikTok('https://www.tiktok.com/@a/video/123') && isTikTok('https://vm.tiktok.com/abc/') && !isTikTok('https://youtube.com/watch?v=x'), 'tiktok url detection');
  }

  // WhatsApp-playable video gate (v3.1.1): HEVC/AV1-in-mp4 must transcode,
  // safe h264+aac+faststart must pass untouched, moov-at-back only remuxes.
  {
    const { videoSafety } = require('../lib/actions');
    const probe = (v, a, fmt = 'mov,mp4,m4a,3gp,3g2,mj2') => ({
      format: { format_name: fmt },
      streams: [
        { codec_type: 'video', codec_name: v[0], pix_fmt: v[1] },
        ...(a ? [{ codec_type: 'audio', codec_name: a }] : []),
      ],
    });
    assert.strictEqual(videoSafety(probe(['h264', 'yuv420p'], 'aac'), true), 'safe', 'h264+aac+faststart is safe');
    assert.strictEqual(videoSafety(probe(['h264', 'yuv420p'], null), true), 'safe', 'silent h264 is safe');
    assert.strictEqual(videoSafety(probe(['h264', 'yuv420p'], 'aac'), false), 'remux', 'moov at back only remuxes');
    assert.strictEqual(videoSafety(probe(['hevc', 'yuv420p'], 'aac'), true), 'transcode', 'hevc-in-mp4 must transcode');
    assert.strictEqual(videoSafety(probe(['av1', 'yuv420p'], 'aac'), true), 'transcode', 'av1-in-mp4 must transcode');
    assert.strictEqual(videoSafety(probe(['h264', 'yuv420p10le'], 'aac'), true), 'transcode', '10-bit h264 must transcode');
    assert.strictEqual(videoSafety(probe(['vp9', 'yuv420p'], 'opus', 'matroska,webm'), true), 'transcode', 'webm vp9/opus must transcode');
    assert.strictEqual(videoSafety(probe(['h264', 'yuv420p'], 'opus'), true), 'transcode', 'opus audio in mp4 must transcode');
  }

  // Hidden .updatev self-test (v3.1.2): owner/sudo only, never in menu/help.
  {
    const uv = cmds.find((c) => c.name === 'updatev');
    assert.ok(uv, 'updatev command missing');
    assert.strictEqual(uv.hidden, true, 'updatev must be hidden');
    assert.strictEqual(uv.owner, true, 'updatev must be owner-gated');
    assert.strictEqual(uv.sudo, true, 'updatev must allow sudo');
    const { _buildSections } = require('../plugins/general');
    for (const isOwner of [true, false]) {
      const sections = _buildSections({ commands: handler.commands, isOwner });
      const listed = sections.flatMap((s) => s.cmds.map((c) => c.name));
      assert.ok(!listed.includes('updatev'), `updatev leaked into menu (isOwner=${isOwner})`);
    }
    // ".update v" routes to the same self-test without touching .update:
    // stub the report so smoke never hits the network.
    const selftest = require('../lib/selftest');
    const realReport = selftest.report;
    selftest.report = async () => 'SELFTEST';
    try {
      const replies = [];
      const ctx = { args: ['v'], config: require('../config'), reply: async (t) => replies.push(t) };
      await cmds.find((c) => c.name === 'update').run(ctx);
      assert.deepStrictEqual(replies, ['SELFTEST'], '.update v must run the self-test');
      replies.length = 0;
      await uv.run(ctx);
      assert.deepStrictEqual(replies, ['SELFTEST'], '.updatev must run the self-test');
    } finally {
      selftest.report = realReport;
    }
  }

  // Knowledge routing (v3.2.1): factual questions go to the AI model,
  // never the wiki dead end. Casual/opinion/action stay non-factual.
  {
    const { isFactualQuestion, needsCurrent } = require('../lib/knowledge');
    for (const q of [
      'what are the specs for dell g5',
      'who is president of nigeria',
      'explain soroban',
      'latest iphone price nigeria',
      'how does photosynthesis work',
    ]) assert.strictEqual(isFactualQuestion(q), true, `factual missed: ${q}`);
    for (const q of ['useless asf', 'what do you think of chijoke', 'play fever by wizkid', 'hi riri']) {
      assert.strictEqual(isFactualQuestion(q), false, `casual/action misrouted: ${q}`);
    }
    assert.strictEqual(needsCurrent('latest iphone price nigeria'), true, 'price needs grounding');
    assert.strictEqual(needsCurrent('explain soroban'), false, 'stable fact needs no grounding');
    // .wiki itself still exists for explicit typed use.
    assert.ok(names.has('wiki'), 'explicit .wiki command must stay');
  }

  // Bootstrap (v3.2.2): panels have no yt-dlp/ffmpeg/ffprobe and skip
  // optional deps, so all three must be downloadable into ./bin,
  // arch-aware, and .updatev must probe the same paths the bot runs.
  {
    const fs = require('fs');
    const path = require('path');
    const boot = require('../lib/bootstrap');
    assert.strictEqual(boot._test.ytdlpAsset('linux', 'x64', false), 'yt-dlp_linux');
    assert.strictEqual(boot._test.ytdlpAsset('linux', 'arm64', false), 'yt-dlp_linux_aarch64');
    assert.strictEqual(boot._test.ytdlpAsset('linux', 'x64', true), 'yt-dlp_musllinux');
    assert.strictEqual(boot._test.ytdlpAsset('linux', 'arm64', true), 'yt-dlp_musllinux_aarch64');
    assert.strictEqual(boot._test.ffmpegAsset('ffmpeg', 'linux', 'x64'), 'ffmpeg-linux-x64.gz');
    assert.strictEqual(boot._test.ffmpegAsset('ffprobe', 'linux', 'arm64'), 'ffprobe-linux-arm64.gz');
    assert.strictEqual(boot._test.ffmpegAsset('ffmpeg', 'win32', 'arm64'), null);
    assert.ok(boot._test.downloadUrl('yt-dlp')?.includes('github.com/yt-dlp/yt-dlp/releases'));
    assert.ok(boot._test.downloadUrl('ffprobe')?.includes('ffprobe-'));
    assert.strictEqual(typeof boot.ensureBinaries, 'function');
    assert.strictEqual(typeof boot.binaryPath, 'function');
    // utils.run + selftest share bootstrap resolution (no PATH guessing).
    const utilsSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'utils.js'), 'utf8');
    const selfSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'selftest.js'), 'utf8');
    assert.ok(utilsSrc.includes("require('./bootstrap').binaryPath"), 'utils.run must use bootstrap paths');
    assert.ok(selfSrc.includes('binaryPath(cmd)'), '.updatev must probe bootstrap paths');
    assert.ok(selfSrc.includes("probe('ffprobe'"), '.updatev must probe ffprobe');
    assert.ok(selfSrc.includes('ensureBinaries()'), '.updatev must retry bootstrap');
  }

  // Channel auto-follow (v3.2.3): invite parsing + config default.
  {
    const cf = require('../lib/channelfollow');
    assert.strictEqual(cf.inviteCode('https://whatsapp.com/channel/0029VbE1Jk7G3R3lO0z5HA2x'), '0029VbE1Jk7G3R3lO0z5HA2x');
    assert.strictEqual(cf.inviteCode('https://example.com/nope'), null);
    assert.strictEqual(typeof cf.followChannel, 'function');
  }


  // .xv (v3.3.8, replaces hidden .xvid v3.2.6; v3.3.9 menu + on by
  // default; v3.3.10 in-chat .xv on|off|status switch, env hard-off):
  // XV_ENABLED unset = enabled, false disables; listed in the
  // menu for everyone, using it owner/sudo + private only, strict URL
  // parser, content filter, search top-5 + 2-min numbered reply,
  // mock download (no live adult fetch).
  {
    const fs = require('fs');
    const config = require('../config');
    const actions = require('../lib/actions');
    const xvlib = require('../lib/xv');
    const { attempts } = require('../lib/ytdlp');
    const xvCmd = cmds.find((c) => c.name === 'xv');
    assert.ok(xvCmd && !xvCmd.hidden, 'xv must exist and be listed in the menu');
    assert.ok((xvCmd.aliases || []).includes('xvid'), 'xvid stays as alias, not a duplicate command');
    assert.ok(!cmds.some((c) => c.name === 'xvid'), 'old xvid command must be gone');
    const { _buildSections } = require('../plugins/general');
    const listedFor = (over) => _buildSections({ commands: handler.commands, isOwner: false, isSudo: false, ...over })
      .flatMap((s) => s.cmds.map((c) => c.name));
    assert.ok(listedFor({}).includes('xv'), 'xv should show in the menu for everyone');
    assert.ok(listedFor({ isOwner: true }).includes('xv'), 'xv should show in owner menu');
    assert.ok(listedFor({ isSudo: true }).includes('xv'), 'xv should show in sudo menu');

    // Config default: XV_ENABLED unset = enabled, false disables.
    {
      const { execFileSync } = require('child_process');
      const readFlag = (env) => execFileSync(process.execPath,
        ['-e', "console.log(require('./config').xvEnabled)"],
        { cwd: require('path').join(__dirname, '..'), env: { ...process.env, ...env }, encoding: 'utf8' }).trim();
      const unsetEnv = { ...process.env };
      delete unsetEnv.XV_ENABLED;
      const readUnset = () => execFileSync(process.execPath,
        ['-e', "console.log(require('./config').xvEnabled)"],
        { cwd: require('path').join(__dirname, '..'), env: unsetEnv, encoding: 'utf8' }).trim();
      assert.strictEqual(readUnset(), 'true', 'XV_ENABLED unset must enable .xv');
      assert.strictEqual(readFlag({ XV_ENABLED: 'true' }), 'true');
      assert.strictEqual(readFlag({ XV_ENABLED: 'false' }), 'false', 'XV_ENABLED=false must disable .xv');
      assert.strictEqual(readFlag({ XV_ENABLED: 'FALSE' }), 'false');
      assert.strictEqual(readFlag({ XV_ENABLED: 'off' }), 'false');
    }

    // URL validation (URL parser, https, xvideos.com + subdomains only)
    assert.ok(xvlib.validateXvUrl('https://www.xvideos.com/video123/adult-woman'));
    assert.ok(xvlib.validateXvUrl('https://xvideos.com/video123/x'));
    assert.ok(xvlib.validateXvUrl('https://m.xvideos.com/video123/x'));
    assert.strictEqual(xvlib.validateXvUrl('http://www.xvideos.com/video123/x'), null, 'http refused');
    assert.strictEqual(xvlib.validateXvUrl('https://xvideos.es/video123/x'), null, 'country domain refused for .xv');
    assert.strictEqual(xvlib.validateXvUrl('https://evilxvideos.com/video123/x'), null);
    assert.strictEqual(xvlib.validateXvUrl('https://xvideos.com.evil.com/video123/x'), null);
    assert.strictEqual(xvlib.validateXvUrl('https://www.xvideos.com@evil.com/video123/x'), null);
    assert.strictEqual(xvlib.validateXvUrl('https://user:pass@www.xvideos.com/video123/x'), null, 'credentials refused');
    assert.strictEqual(xvlib.validateXvUrl('https://www.xvideos.com:8443/video123/x'), null, 'explicit port refused');
    assert.strictEqual(xvlib.validateXvUrl('not a url'), null);
    assert.strictEqual(xvlib.validateXvUrl('https://www.youtube.com/watch?v=x'), null);
    // detection for .dl gating stays broad (country domains gated, not bypassed)
    assert.ok(actions.isXvid('https://xvideos.es/video1/x'));
    assert.ok(!actions.isXvid('https://evilxvideos.com/video1/x'));
    assert.deepStrictEqual(attempts(['https://www.xvideos.com/video1/x']).map((a) => a.label), ['plain'], 'adult site must never get cookies');

    // Content filter: minors / non-consent / hidden camera, incl. coded forms
    for (const bad of [
      'teen girl', 'schoolgirl', 'school-girl uniform', 'sch00lgirl', '16yo', '17 years old',
      'underage', 'barely legal', 'young girl', 'loli', 'forced', 'rape', 'non-consensual',
      'passed out drunk', 'hidden camera', 'hiddencam', 'spy cam', 'upskirt', 'voyeur',
      'secretly recorded', 'leaked video', 'stepdaughter',
    ]) assert.ok(xvlib.isBlockedContent(bad), `filter must block: ${bad}`);
    for (const ok of ['adult woman 25 years old', 'milf next door', 'amateur couple', '18+ verified adults']) {
      assert.ok(!xvlib.isBlockedContent(ok), `filter must allow: ${ok}`);
    }
    assert.ok(xvlib.urlBlocked('https://www.xvideos.com/video1/hidden-camera-in-room'));
    assert.ok(!xvlib.urlBlocked('https://www.xvideos.com/video1/adult-woman-at-home'));

    // Search parsing + filtering (fixture HTML, no live fetch)
    const fixture = `
      <div class="thumb-block"><a href="/video111/adult-woman-one" title="Adult Woman One"><img alt="x"></a>
      <span class="duration">12 min</span></div>
      <div class="thumb-block"><a href="/video222/teen-girl" title="Teen Girl">x</a>
      <span class="duration">5 min</span></div>
      <div class="thumb-block"><a href="/video333/hidden-cam" title="Something">x</a>
      <span class="duration">5 min</span></div>
      <div class="thumb-block"><a href="/video444/adult-couple" title="Adult Couple &amp; Friends">x</a>
      <span class="duration">8:30</span></div>
      <div class="thumb-block"><a href="/video111/adult-woman-one" title="Adult Woman One">x</a></div>
      <div class="thumb-block"><a href="/profiles/someone" title="Profile">x</a></div>`;
    const parsed = xvlib.parseSearchResults(fixture);
    assert.strictEqual(parsed.length, 2, 'blocked + duplicate + profile results filtered');
    assert.strictEqual(parsed[0].title, 'Adult Woman One');
    assert.strictEqual(parsed[0].duration, '12 min');
    assert.strictEqual(parsed[0].url, 'https://www.xvideos.com/video111/adult-woman-one');
    assert.strictEqual(parsed[1].title, 'Adult Couple & Friends');

    // Pending list expiry (2 minutes)
    xvlib.setPending('k', parsed, 1_000_000);
    assert.strictEqual(xvlib.takePending('k', 1_000_000 + 119_000).length, 2);
    assert.strictEqual(xvlib.takePending('k', 1_000_000 + 121_000), null, 'list expires after 2 min');
    xvlib.clearPending('k');

    // yt-dlp args: arg array, no shell, exact safety flags
    const args = xvlib.downloadArgs('https://www.xvideos.com/video1/x', '/tmp/xv/video.%(ext)s', '/bin/ffmpeg');
    assert.ok(args.includes('--no-playlist'));
    assert.ok(args.some((a) => a.includes('height<=480') && a.includes('ext=mp4')), 'mp4 <=480p format');
    assert.ok(args.includes('--merge-output-format') && args.includes('mp4'));
    assert.ok(args.includes('--max-filesize') && args.includes(`${xvlib.maxMb()}M`));
    assert.strictEqual(args[args.length - 2], '--');
    assert.strictEqual(args[args.length - 1], 'https://www.xvideos.com/video1/x');

    // Permissions + command flow with mocked download/search
    const downloadPlugin = require('../plugins/download');
    const realDownloadAndSend = xvlib.downloadAndSend;
    const realSearch = xvlib.searchXv;
    const downloads = [];
    xvlib.downloadAndSend = async (sock, jid, url) => { downloads.push({ jid, url }); };
    xvlib.searchXv = async () => parsed;
    const mkCtx = (over) => {
      const replies = [];
      return { replies, ctx: {
        text: 'https://www.xvideos.com/video111/adult-woman-one', args: [], quoted: null,
        jid: '2348000000001@s.whatsapp.net', sender: '2348000000001@s.whatsapp.net',
        isGroup: false, isOwner: false, isSudo: false, config,
        sock: { sendMessage: async () => {} },
        reply: async (t) => replies.push(t), msg: { message: { conversation: '' } }, ...over,
      } };
    };
    try {
      // Disabled via XV_ENABLED=false: owner hears why, stranger hears nothing, no download.
      config.xvEnabled = false;
      let m = mkCtx({ isOwner: true });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('XV_ENABLED'), 'owner told how to enable');
      m = mkCtx({});
      await xvCmd.run(m.ctx);
      assert.deepStrictEqual(m.replies, [], 'disabled .xv silent for strangers');
      assert.strictEqual(downloads.length, 0);
      assert.throws(() => actions.assertXvidAllowed('https://www.xvideos.com/video1/x'), (e) => e.silent === true);

      // In-chat switch (v3.3.10): default ON, persisted, owner/sudo
      // private only; env false stays hard-off over the switch.
      const store = require('../lib/store');
      assert.strictEqual(store.db.xvOn, true, 'xv switch defaults ON');
      config.xvEnabled = true;
      m = mkCtx({ isOwner: true, text: 'status' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('xv is *ON*'), 'status reports ON by default');
      // Stranger cannot flip it; group owner cannot either.
      m = mkCtx({ text: 'off' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('owner/sudo only'));
      assert.strictEqual(store.db.xvOn, true, 'stranger cannot switch xv off');
      m = mkCtx({ isOwner: true, isGroup: true, jid: '120363000000000000@g.us', text: 'off' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('private chat only'));
      assert.strictEqual(store.db.xvOn, true, 'group cannot switch xv');
      // Sudo switches off: persisted, downloads/search/number replies stop.
      m = mkCtx({ isSudo: true, text: 'off' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('xv is *OFF*'));
      assert.strictEqual(store.db.xvOn, false, 'switch persisted in store');
      assert.strictEqual(xvlib.enabled(), false);
      m = mkCtx({ isOwner: true });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('.xv on'), 'owner told how to switch back on');
      assert.strictEqual(downloads.length, 0, 'no download while switched off');
      xvlib.setPending(`${m.ctx.jid}|${m.ctx.sender}`, parsed);
      const numOff = mkCtx({ isOwner: true });
      numOff.ctx.msg = { message: { conversation: '1' } };
      await downloadPlugin.onMessage(numOff.ctx);
      assert.strictEqual(downloads.length, 0, 'number reply dead while switched off');
      xvlib.clearPending(`${m.ctx.jid}|${m.ctx.sender}`);
      // Owner switches back on.
      m = mkCtx({ isOwner: true, text: 'on' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('xv is *ON*'));
      assert.strictEqual(store.db.xvOn, true);
      assert.strictEqual(xvlib.enabled(), true);
      // Env hard-off wins even with switch ON, and status says so.
      config.xvEnabled = false;
      assert.strictEqual(xvlib.enabled(), false, 'XV_ENABLED=false hard-off over switch');
      m = mkCtx({ isOwner: true, text: 'on' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('hard-off'), 'status names the env hard-off');
      assert.strictEqual(xvlib.enabled(), false, 'in-chat on cannot beat env hard-off');
      config.xvEnabled = true;
      assert.strictEqual(xvlib.enabled(), true, 'env restored + switch on = enabled');

      // Generic paths (Riri/sticker/.audio fallthrough) refuse adult hosts
      // even when enabled — .xv private path is the only way in.
      assert.throws(() => actions.assertXvidAllowed('https://www.xvideos.com/video1/x'), (e) => e.silent === true);
      // Enabled but stranger: refused, no download.
      m = mkCtx({});
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('owner/sudo only'));
      assert.strictEqual(downloads.length, 0);
      // Enabled, owner, group: refused (never DM-redirected).
      m = mkCtx({ isOwner: true, isGroup: true, jid: '120363000000000000@g.us' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('private chat only'));
      assert.strictEqual(downloads.length, 0);
      // .dl adult link in group: silent, no download, no DM redirect.
      m = mkCtx({ isOwner: true, isGroup: true, jid: '120363000000000000@g.us' });
      await cmds.find((c) => c.name === 'dl').run(m.ctx);
      assert.deepStrictEqual(m.replies, [], 'group adult .dl silent');
      assert.strictEqual(downloads.length, 0);
      // Owner DM link: downloads to that private chat.
      m = mkCtx({ isOwner: true });
      await xvCmd.run(m.ctx);
      assert.strictEqual(downloads.length, 1);
      assert.strictEqual(downloads[0].jid, m.ctx.jid);
      // Sudo DM blocked-content link: refused before download.
      m = mkCtx({ isSudo: true, text: 'https://www.xvideos.com/video9/hidden-camera' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('blocked'));
      assert.strictEqual(downloads.length, 1);
      // Blocked search query: refused, search never runs.
      let searched = false;
      xvlib.searchXv = async () => { searched = true; return parsed; };
      m = mkCtx({ isOwner: true, text: 'teen girl' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('blocked'));
      assert.strictEqual(searched, false);
      // Search -> numbered list -> reply "2" downloads result 2.
      xvlib.searchXv = async () => parsed;
      m = mkCtx({ isOwner: true, text: 'adult couple' });
      await xvCmd.run(m.ctx);
      assert.ok(m.replies[0].includes('1. Adult Woman One (12 min)'));
      assert.ok(m.replies[0].includes('2. Adult Couple'));
      const pick = mkCtx({ isOwner: true });
      pick.ctx.msg = { message: { conversation: '2' } };
      await downloadPlugin.onMessage(pick.ctx);
      assert.strictEqual(downloads.length, 2);
      assert.strictEqual(downloads[1].url, parsed[1].url);
      // List consumed: another "2" does nothing.
      await downloadPlugin.onMessage(pick.ctx);
      assert.strictEqual(downloads.length, 2);
      // Stranger number reply never downloads.
      xvlib.setPending(`${m.ctx.jid}|2348000000099@s.whatsapp.net`, parsed);
      const stranger = mkCtx({ sender: '2348000000099@s.whatsapp.net' });
      stranger.ctx.msg = { message: { conversation: '1' } };
      await downloadPlugin.onMessage(stranger.ctx);
      assert.strictEqual(downloads.length, 2);
      xvlib.clearPending(`${m.ctx.jid}|2348000000099@s.whatsapp.net`);
    } finally {
      xvlib.downloadAndSend = realDownloadAndSend;
      xvlib.searchXv = realSearch;
      config.xvEnabled = true; // back to default
      require('../lib/store').db.xvOn = true;
    }

    // Mock exec download: temp dir created + cleaned, size cap, one-at-a-time.
    {
      config.xvEnabled = true;
      const sent = [];
      let seenDir = null;
      const fakeExec = async (bin, argv, timeout) => {
        assert.ok(!String(bin).includes(' '), 'execFile binary, no shell string');
        assert.ok(timeout > 0, 'timeout set');
        const out = argv[argv.indexOf('-o') + 1];
        seenDir = require('path').dirname(out);
        fs.writeFileSync(out.replace('%(ext)s', 'mp4'), Buffer.alloc(1024, 1));
        return '';
      };
      const r = await xvlib.downloadAndSend(null, '2348@s.whatsapp.net',
        'https://www.xvideos.com/video111/adult-woman-one',
        { execFile: fakeExec, sendMessage: async (to, c) => sent.push({ to, c }) });
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].c.mimetype, 'video/mp4');
      assert.ok(r.sizeMb < 1);
      assert.ok(seenDir && !fs.existsSync(seenDir), 'temp dir deleted after success');
      // Oversize file rejected + cleaned.
      const bigExec = async (bin, argv) => {
        const out = argv[argv.indexOf('-o') + 1];
        seenDir = require('path').dirname(out);
        const f = out.replace('%(ext)s', 'mp4');
        const fd = fs.openSync(f, 'w');
        fs.ftruncateSync(fd, (xvlib.maxMb() + 1) * 1024 * 1024);
        fs.closeSync(fd);
        return '';
      };
      await assert.rejects(
        xvlib.downloadAndSend(null, '2348@s.whatsapp.net', 'https://www.xvideos.com/video111/x',
          { execFile: bigExec, sendMessage: async () => { throw new Error('must not send'); } }),
        /over limit/
      );
      assert.ok(!fs.existsSync(seenDir), 'temp dir deleted after failure');
      config.xvEnabled = true; // back to default
    }
  }

// Disk janitor (v3.2.8 ENOSPC): prunes caches oldest-first to caps, never
// touches session/settings/code; ENOSPC retries once after cleanup.
{
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const disk = require('../lib/disk');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vortex-disk-'));
  const mk = (rel, bytes, ageMs = 0) => {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(bytes, 1));
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(f, t, t);
    return f;
  };
  const H = 3600_000;
  mk('tmp/old.mp4', 2048, 48 * H);           // crash leak: pruned by age
  mk('tmp/fresh.mp4', 2048);                 // in-flight: kept
  mk('tmp/anti/a1', 2048, 48 * H);           // anti-delete media: pruned
  mk('session/data/songcache/old.mp3', 2048, 40 * 24 * H);
  mk('session/data/songcache/new.mp3', 2048);
  mk('session/data/db.json', 2048, 40 * 24 * H);   // settings: NEVER
  mk('session/data/menu.jpg', 2048, 40 * 24 * H);  // NEVER
  mk('session/creds.json', 2048, 40 * 24 * H);     // login: NEVER
  mk('data/vo/old.bin', 2048, 48 * H);
  mk('data/vo/index.json', 100, 48 * H);           // kept
  mk('bin/ffmpeg.part', 2048, 48 * H);             // partial: pruned
  mk('bin/ffmpeg', 2048, 48 * H);                  // working binary: kept
  mk('bot.log', 2048, 40 * 24 * H);
  mk('.env', 100, 40 * 24 * H);                    // NEVER
  const r = disk.cleanup({ root });
  assert.ok(r.freed >= 2048 * 5, `janitor must free cache bytes, freed ${r.freed}`);
  for (const gone of ['tmp/old.mp4', 'tmp/anti/a1', 'session/data/songcache/old.mp3', 'data/vo/old.bin', 'bin/ffmpeg.part', 'bot.log'])
    assert.ok(!fs.existsSync(path.join(root, gone)), `${gone} must be pruned`);
  for (const kept of ['tmp/fresh.mp4', 'session/data/songcache/new.mp3', 'session/data/db.json', 'session/data/menu.jpg', 'session/creds.json', 'data/vo/index.json', 'bin/ffmpeg', '.env'])
    assert.ok(fs.existsSync(path.join(root, kept)), `${kept} must survive cleanup`);
  assert.ok(disk.isEnospc(Object.assign(new Error('write'), { code: 'ENOSPC' })));
  assert.ok(disk.isEnospc(new Error('ENOSPC: no space left on device, write')));
  assert.ok(!disk.isEnospc(new Error('boom')));
  const { explain } = require('../lib/ytdlp');
  assert.match(explain(new Error('ENOSPC: no space left on device, write')), /storage quota/);
  fs.rmSync(root, { recursive: true, force: true });
}

  // ENOSPC: cleanup + one retry, then clean error (never raw dump).
  {
    const disk = require('../lib/disk');
    let calls = 0;
    const ok = await disk.withDiskRetry(async () => { if (++calls === 1) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); return 'done'; });
    assert.strictEqual(ok, 'done'); assert.strictEqual(calls, 2);
    await assert.rejects(
      disk.withDiskRetry(async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); }),
      /storage quota/
    );
  }

  // Big-video shrink (v3.2.9): fetchToFile must stream + shrink remote
  // originals over threshold instead of storing them (panel quota ENOSPC
  // with 18GB host free, X 54.2MB/521s seen live 2026-12-30).
  {
    const actions = require('../lib/actions');
    assert.strictEqual(typeof actions.fetchToFile, 'function');
    assert.strictEqual(typeof actions.shrinkRemoteVideo, 'function');
    const disk = require('../lib/disk');
    const fs = require('fs');
    const path = require('path');
    const os2 = require('os');
    const root2 = fs.mkdtempSync(path.join(os2.tmpdir(), 'vortex-probe-'));
    assert.strictEqual(disk.writeProbe(root2, 1024), true);
    assert.ok(!fs.readdirSync(path.join(root2, 'tmp')).length, 'probe file must be deleted');
    fs.rmSync(root2, { recursive: true, force: true });
  }

  // .reactions off (v3.3.2): central gate drops every outgoing reaction.
  {
    const store = require('../lib/store');
    const { reactionsEnabled, shouldDropReaction } = require('../lib/reactions');
    const before = store.db.cmdReactions;
    store.db.cmdReactions = false;
    assert.strictEqual(reactionsEnabled(), false);
    assert.strictEqual(shouldDropReaction({ react: { text: '💾', key: {} } }), true, 'save reaction must drop when off');
    assert.strictEqual(shouldDropReaction({ text: 'hi' }), false, 'normal messages unaffected');
    store.db.cmdReactions = true;
    assert.strictEqual(shouldDropReaction({ react: { text: '💾', key: {} } }), false, 'reactions pass when on');
    store.db.cmdReactions = before;
    assert.ok(names.has('reactions') && names.has('reaction'), '.reactions + .reaction alias must exist');
  }

  // Global AI disable (v3.3.3): .ai disable silences Riri/.ask everywhere,
  // commands still work, .ai enable restores. Persisted in store.
  {
    const aiPlugin = require('../plugins/ai');
    const aiCmd = cmds.find((c) => c.name === 'ai');
    const askCmd = cmds.find((c) => c.name === 'ask');
    const replies = [];
    const mkCtx = (args, text = '') => ({
      isOwner: true, isSudo: false, isGroup: true, jid: G, sender: '2349067275925@s.whatsapp.net',
      args, text, config: require('../config'), reply: async (t) => { replies.push(t); },
      sock, msg: mk('ai-test', '.ai'), content: {}, quoted: null,
    });
    const beforeDisabled = store.db.aiDisabled;
    try {
      await aiCmd.run(mkCtx(['disable']));
      assert.strictEqual(store.db.aiDisabled, true);
      assert.strictEqual(aiPlugin._aiDisabled(), true);
      assert.match(replies.at(-1), /disabled globally/);
      // Name trigger in a group with .ai on: silent, no AI call.
      store.db.aiChats[G] = true;
      const sentBefore = sentMsgs.length;
      await aiPlugin.onMessage({ ...mkCtx([]), msg: mk('ai-off1', 'riri hello'), fromMe: false });
      assert.strictEqual(sentMsgs.length, sentBefore, 'disabled AI must stay silent on name trigger');
      // .ask: short disabled reply, no AI call.
      await askCmd.run(mkCtx([], 'what is 2+2'));
      assert.match(replies.at(-1), /AI is disabled/);
      // .ai on while disabled warns instead of pretending.
      await aiCmd.run(mkCtx(['on']));
      assert.match(replies.at(-1), /disabled globally/);
      await aiCmd.run(mkCtx(['status']));
      assert.match(replies.at(-1), /Global AI: DISABLED/);
      // Non-owner cannot flip the switch.
      await aiCmd.run({ ...mkCtx(['enable']), isOwner: false });
      assert.strictEqual(store.db.aiDisabled, true, 'non-owner must not enable AI');
      await aiCmd.run(mkCtx(['enable']));
      assert.strictEqual(store.db.aiDisabled, false);
      assert.match(replies.at(-1), /enabled globally/);
    } finally {
      store.db.aiDisabled = beforeDisabled;
      delete store.db.aiChats[G];
      store.saveNow();
    }
  }

  // .autoread (v3.3.4): default off = nothing marked read (notifications
  // normal); on = fresh incoming chat keys only, owner/sudo switch persisted.
  {
    const { autoreadEnabled, keysToMarkRead } = require('../lib/autoread');
    const autoCmd = cmds.find((c) => c.name === 'autoread');
    assert.ok(autoCmd && names.has('readreceipts'), '.autoread + alias must exist');
    const replies = [];
    const mkCtx = (args, isOwner = true) => ({
      isOwner, isSudo: false, args, config: require('../config'),
      reply: async (t) => { replies.push(t); },
    });
    const now = Date.now();
    const batch = [
      mk('ar1', 'hi', { remoteJid: '2348000000002@s.whatsapp.net', participant: undefined }),
      mk('ar1', 'hi', { remoteJid: '2348000000002@s.whatsapp.net', participant: undefined }), // dupe
      mk('ar2', 'mine', { fromMe: true }),
      mk('ar3', 'status', { remoteJid: 'status@broadcast' }),
      { ...mk('ar4', 'old'), messageTimestamp: Math.floor(now / 1000) - 3600 },
    ].map((m) => ({ messageTimestamp: Math.floor(now / 1000), ...m }));
    const before = store.db.autoRead;
    try {
      store.db.autoRead = false;
      assert.strictEqual(autoreadEnabled(), false);
      assert.deepStrictEqual(keysToMarkRead(batch, 'notify', now), [], 'off must mark nothing read');
      await autoCmd.run(mkCtx(['status']));
      assert.match(replies.at(-1), /Auto-read is \*OFF\*/);
      await autoCmd.run(mkCtx(['on'], false));
      assert.strictEqual(store.db.autoRead, false, 'non-owner must not enable autoread');
      await autoCmd.run(mkCtx(['on']));
      assert.strictEqual(store.db.autoRead, true);
      assert.match(replies.at(-1), /Auto-read is \*ON\*/);
      const keys = keysToMarkRead(batch, 'notify', now);
      assert.strictEqual(keys.length, 1, 'only the fresh incoming DM key, deduped');
      assert.strictEqual(keys[0].id, 'ar1');
      assert.deepStrictEqual(keysToMarkRead(batch, 'append', now), [], 'history replays never marked');
      await autoCmd.run(mkCtx(['off']));
      assert.strictEqual(store.db.autoRead, false);
    } finally {
      store.db.autoRead = before;
      store.saveNow();
    }
  }


  // .presence ghost mode (v3.3.5): default offline so phone notifications
  // work; creds.update normalisation blocks Baileys' bare-presence bug.
  {
    const { presenceOnline, normalizeCredsUpdate, installGhostPresence } = require('../lib/presence');
    const presCmd = cmds.find((c) => c.name === 'presence');
    assert.ok(presCmd && names.has('ghost'), '.presence + .ghost alias must exist');
    const me = { id: '2348000000001@s.whatsapp.net', name: 'Tee' };
    assert.deepStrictEqual(normalizeCredsUpdate({ noiseKey: 1 }, me), { noiseKey: 1, me }, 'partial creds.update gets stored me');
    assert.deepStrictEqual(normalizeCredsUpdate({ me: { name: 'New' } }, me), { me: { name: 'New' } }, 'real push-name update untouched');
    const sentPresence = [];
    const listeners = {};
    const fakeSock = {
      user: { id: me.id },
      authState: { creds: { me } },
      ev: { emit: (e, d) => { (listeners[e] ||= []).push(d); return true; }, on: () => {} },
      sendPresenceUpdate: async (type, jid) => { sentPresence.push([type, jid]); },
    };
    const before = store.db.presenceOnline;
    try {
      store.db.presenceOnline = false;
      assert.strictEqual(presenceOnline(), false, 'ghost is default');
      installGhostPresence(fakeSock);
      fakeSock.ev.emit('creds.update', { noiseKey: 2 });
      assert.deepStrictEqual(listeners['creds.update'][0].me, me, 'emit normalised before Baileys listener');
      await fakeSock.sendPresenceUpdate('available');
      assert.deepStrictEqual(sentPresence, [], 'available dropped in ghost mode');
      await fakeSock.sendPresenceUpdate('composing', 'x@s.whatsapp.net');
      assert.deepStrictEqual(sentPresence, [['composing', 'x@s.whatsapp.net']], 'typing still shows during commands');
      const replies = [];
      const mkCtx = (args, isOwner = true) => ({
        isOwner, isSudo: false, args, config: require('../config'), sock: fakeSock,
        reply: async (t) => { replies.push(t); },
      });
      await presCmd.run(mkCtx(['on'], false));
      assert.strictEqual(store.db.presenceOnline, false, 'non-owner must not flip presence');
      await presCmd.run(mkCtx(['status']));
      assert.match(replies.at(-1), /GHOST/);
      await presCmd.run(mkCtx(['on']));
      assert.strictEqual(store.db.presenceOnline, true);
      await fakeSock.sendPresenceUpdate('available');
      assert.ok(sentPresence.some(([t]) => t === 'available'), 'available passes when presence on');
      await presCmd.run(mkCtx(['off']));
      assert.strictEqual(store.db.presenceOnline, false);
    } finally {
      store.db.presenceOnline = before;
      store.saveNow();
    }
  }

// Word Grid (v3.3.7, 10x10/14 words + direction quota v3.3.13): every
// puzzle is exactly 5 horizontal / 5 vertical / 4 diagonal with all 8
// directions present (random directions self-reinforced into all-horizontal
// boards), words readable along their direction, strike lines land on the
// first/last letter centres, masked caption, find flow +10 aura.
{
  const grid = require('../lib/games/grid');
  for (let i = 0; i < 200; i++) {
    const puzzle = grid._test.buildPuzzle();
    assert.ok(puzzle, 'grid puzzle must build');
    assert.strictEqual(puzzle.grid.length, 10);
    assert.ok(puzzle.grid.every((row) => row.length === 10 && row.every((ch) => /^[a-z]$/.test(ch))));
    assert.strictEqual(puzzle.placed.length, 14);
    assert.deepStrictEqual(
      puzzle.placed.map((x) => x.word.length).sort((a, b) => a - b),
      [3, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 9, 10]
    );
    const dirs = puzzle.placed.map((x) => `${x.dr},${x.dc}`);
    assert.strictEqual(dirs.filter((d) => d.startsWith('0,')).length, 5, '5 horizontal');
    assert.strictEqual(dirs.filter((d) => d.endsWith(',0')).length, 5, '5 vertical');
    assert.strictEqual(dirs.filter((d) => !d.startsWith('0,') && !d.endsWith(',0')).length, 4, '4 diagonal');
    assert.strictEqual(new Set(dirs).size, 8, 'all 8 directions incl. reverses');
    for (const p of puzzle.placed) {
      const read = [...p.word].map((_, k) => puzzle.grid[p.r + p.dr * k][p.c + p.dc * k]).join('');
      assert.strictEqual(read, p.word, `placed word must read back: ${p.word}`);
      const [x1, y1, x2, y2] = grid._test.strikeLine(p);
      assert.strictEqual(x2 - x1, p.dc * (p.word.length - 1) * grid._test.CELL, `strike dx ${p.word}`);
      assert.strictEqual(y2 - y1, p.dr * (p.word.length - 1) * grid._test.CELL, `strike dy ${p.word}`);
    }
  }
  assert.strictEqual(grid._test.mask('apple'), 'A____');
  const sent = [];
  const g = {
    jid: '123@g.us', startedAt: Date.now() - 65000, over: false,
    sock: { sendMessage: async (jid, content) => { sent.push(content); } },
    say: async (text, mentions = []) => { sent.push({ text, mentions }); },
    score: () => {}, end() { this.over = true; },
  };
  await grid.start(g);
  assert.strictEqual(sent.length, 1, 'grid start posts one board');
  const cap = sent[0].caption || sent[0].text;
  assert.match(cap, /Word Grid/);
  assert.match(cap, /14 words left/);
  assert.ok(!g.placed.some((p) => cap.includes(p.word.toUpperCase())), 'caption must mask every word');
  const ctx = { player: { jid: '2348000000000@s.whatsapp.net', name: 'Tee' }, msg: {} };
  await grid.onText(g, ctx, 'zzzzzz');
  assert.strictEqual(sent.length, 1, 'wrong word stays silent');
  for (const p of [...g.placed]) await grid.onText(g, ctx, p.word);
  const texts = sent.map((m) => m.caption || m.text || '');
  assert.ok(texts.some((t) => /found \*/.test(t) && /\+10 aura/.test(t)), 'find confirms +10 aura');
  assert.ok(texts.some((t) => /13 words left/.test(t)), 'board updates words left');
  assert.ok(texts.at(-1).includes('Word Grid complete') && texts.at(-1).includes('Time taken: 1m'), 'complete summary with time');
  assert.ok(texts.at(-1).includes('14 words') && texts.at(-1).includes('+140 aura'), 'summary lists player aura');
  assert.ok(g.over, 'game ends on completion');
}

{
  // WCG dictionary update (v3.3.14): modern / Nigerian / slang / proper
  // nouns people type in a GC were rejected as "not in my dictionary"
  // (the base list is older British spelling, no capitalised words).
  const words = require('../lib/words');
  const { EXTRA_WORDS } = require('../lib/words-extra');
  const accepted = [
    // modern tech / social
    'whatsapp', 'instagram', 'tiktok', 'youtube', 'wifi', 'offline', 'bluetooth',
    'signup', 'app', 'selfie', 'emoji', 'meme', 'hashtag', 'viral', 'screenshot',
    'voicenote', 'airpods', 'smartphone', 'influencer', 'livestream', 'podcast',
    'crypto', 'bitcoin', 'ethereum', 'blockchain', 'fintech', 'opay', 'palmpay',
    'transfer', 'airtime', 'recharge', 'generator', 'inverter',
    // calendar / proper nouns (lowercased by the game before checking)
    'monday', 'friday', 'sunday', 'january', 'february', 'december', 'christmas',
    'africa', 'nigeria', 'nigerian', 'lagos', 'abuja', 'kaduna', 'enugu', 'hausa',
    'yoruba', 'igbo', 'spanish', 'arabic',
    // American spellings
    'center', 'behavior', 'favorite', 'color', 'theater', 'organization',
    'traveling', 'travelling', 'cancelled', 'cancelling',
    // slang / contractions people actually type
    'vibes', 'bestie', 'homie', 'shawty', 'situationship', 'ghosting', 'simping',
    'fomo', 'yolo', 'lol', 'bruh', 'rizz', 'aura', 'lowkey', 'dont', 'cant', 'gonna',
    // Nigerian food / pidgin / everyday
    'jollof', 'suya', 'garri', 'egusi', 'amala', 'fufu', 'akara', 'ewedu', 'zobo',
    'kunu', 'kilishi', 'shawarma', 'indomie', 'wahala', 'abeg', 'oya', 'chai',
    'owambe', 'agbada', 'kaftan', 'gele', 'sapa', 'japa', 'agbero', 'danfo', 'keke',
    'okada', 'jamb', 'waec', 'nysc', 'corper', 'hostel', 'roommate',
    // entertainment
    'anime', 'manga', 'cosplay', 'afrobeats', 'amapiano', 'wizkid', 'davido',
    'arsenal', 'chelsea', 'liverpool', 'barcelona', 'afcon', 'worldcup',
  ];
  for (const w of accepted) assert.ok(words.isWord(w), `dictionary must accept ${w}`);
  for (const w of ['zzzzzz', 'asdfgh', 'qwertyui', 'blorple', 'snizzlefrax']) {
    assert.ok(!words.isWord(w), `dictionary must still reject gibberish ${w}`);
  }
  assert.ok(words.dictionarySize > 107000, 'dictionary grew past the old ~106k');
  // extra list hygiene: lowercase alpha only, no duplicates, no profanity/slurs
  assert.strictEqual(new Set(EXTRA_WORDS).size, EXTRA_WORDS.length, 'no duplicate extra words');
  assert.ok(EXTRA_WORDS.every((w) => /^[a-z]+$/.test(w)), 'extra words are lowercase alpha');
  const rude = ['fuck', 'shit', 'bitch', 'bastard', 'asshole', 'dick', 'pussy', 'cock', 'nigga', 'nigger', 'porn'];
  assert.ok(!EXTRA_WORDS.some((w) => rude.includes(w)), 'no profanity/slurs added');
  // answers still come from the clean common list, never from extras
  const common = new Set(require('../assets/words.json').common);
  assert.ok(![...common].some((w) => rude.includes(w)), 'common answers stay clean');
  for (let i = 0; i < 200; i++) assert.ok(common.has(words.pickBetween(4, 10)), 'picked answer is a common word');
}

  console.log(`smoke ok: ${cmds.length} commands, ${names.size} names`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

// reply-"send" status saver (v3.2.4): exact trigger only, rate limited.
const statusPlugin = require('../plugins/status');
assert.ok(statusPlugin._test.SEND_TRIGGER.test('send'));
assert.ok(statusPlugin._test.SEND_TRIGGER.test('pls send'));
assert.ok(!statusPlugin._test.SEND_TRIGGER.test('send money to him'));
assert.ok(!statusPlugin._test.SEND_TRIGGER.test('resend'));
