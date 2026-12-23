// ibro-inspired batch: economy, fun, extra games, anime, search, sports.
// No API keys required. No .add, no adult, no spam/ban-risk automation.
const store = require('../lib/store');
const { getTargets, num } = require('../lib/group');

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const ri = (min, max) => min + Math.floor(Math.random() * (max - min + 1));
const fmt = (n) => Number(n || 0).toLocaleString('en-US');

async function getJSON(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'VortexBot/1.0', accept: 'application/vnd.api+json, application/json' } });
  if (!res.ok) throw new Error(`service answered ${res.status}`);
  return res.json();
}
async function getBuffer(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'VortexBot/1.0', accept: 'application/vnd.api+json, application/json' } });
  if (!res.ok) throw new Error(`service answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------------- economy (persistent in store.db.economy) ----------------
function acct(ctx, jid) {
  store.db.economy = store.db.economy || {};
  const id = num(jid || ctx.player.jid);
  if (!store.db.economy[id]) {
    store.db.economy[id] = { name: ctx.player.name || id, wallet: 500, bank: 0, inv: [], lastDaily: 0, lastWork: 0, lastRob: 0, streak: 0 };
  }
  const a = store.db.economy[id];
  if (!jid && ctx.player.name) a.name = ctx.player.name;
  return [id, a];
}
const SHOP = [
  { id: 'phone', name: '📱 Phone', price: 2000 },
  { id: 'laptop', name: '💻 Laptop', price: 8000 },
  { id: 'car', name: '🚗 Car', price: 50000 },
  { id: 'house', name: '🏠 House', price: 200000 },
  { id: 'pizza', name: '🍕 Pizza', price: 300 },
  { id: 'shield', name: '🛡️ Rob Shield', price: 1500 },
];
const JOBS = ['delivered packages', 'fixed a generator', 'sold gala at the junction', 'coded a landing page', 'drove a keke shift', 'tutored maths', 'flipped sneakers', 'edited a video'];

const economyCmds = [
  { name: 'bal', aliases: ['balance', 'wallet'], cat: 'Economy', public: true, desc: 'Your Vortex coins: .bal (or reply/@mention for theirs)',
    async run(ctx) { const [t] = getTargets(ctx); if (t && num(t) !== num(ctx.player.jid)) { const id = num(t); const a = (store.db.economy || {})[id]; if (!a) return ctx.reply('They have no Vortex coins yet.'); return ctx.reply(`💰 *${a.name || id}*\n👛 Wallet: ${fmt(a.wallet)} coins\n🏦 Bank: ${fmt(a.bank)} coins\n📊 Net: ${fmt(a.wallet + a.bank)}`); } const [id, a] = acct(ctx); await ctx.reply(`💰 *${a.name || id}*\n👛 Wallet: ${fmt(a.wallet)} coins\n🏦 Bank: ${fmt(a.bank)} coins\n📊 Net: ${fmt(a.wallet + a.bank)}`); } },
  { name: 'daily', cat: 'Economy', public: true, desc: 'Claim daily coins (streak bonus)',
    async run(ctx) { const [, a] = acct(ctx); const now = Date.now(); const left = 20 * 3600e3 - (now - a.lastDaily);
      if (left > 0) return ctx.reply(`⏳ Daily already claimed. Come back in ${Math.ceil(left / 3600e3)}h.`);
      a.streak = now - a.lastDaily < 48 * 3600e3 ? (a.streak || 0) + 1 : 1;
      const amt = 500 + Math.min(a.streak, 10) * 50; a.wallet += amt; a.lastDaily = now; store.save();
      await ctx.reply(`🎁 Daily claimed: *+${fmt(amt)}* coins (streak ${a.streak}🔥)\n👛 Wallet: ${fmt(a.wallet)}`); } },
  { name: 'work', cat: 'Economy', public: true, desc: 'Work a shift for coins (1h cooldown)',
    async run(ctx) { const [, a] = acct(ctx); const now = Date.now(); const left = 3600e3 - (now - a.lastWork);
      if (left > 0) return ctx.reply(`⏳ Rest small. Work again in ${Math.ceil(left / 60e3)}m.`);
      const amt = ri(150, 600); a.wallet += amt; a.lastWork = now; store.save();
      await ctx.reply(`🛠️ You ${pick(JOBS)} and earned *+${fmt(amt)}* coins.\n👛 Wallet: ${fmt(a.wallet)}`); } },
  { name: 'rob', cat: 'Economy', public: true, desc: 'Try rob someone: .rob @user (risky, 2h cooldown)',
    async run(ctx) { const [t] = getTargets(ctx); if (!t) return ctx.reply('.rob @user');
      if (num(t) === num(ctx.player.jid)) return ctx.reply('You cannot rob yourself 😂');
      const [, me] = acct(ctx); const [, vic] = acct(ctx, t); const now = Date.now();
      const left = 2 * 3600e3 - (now - me.lastRob);
      if (left > 0) return ctx.reply(`⏳ Lay low for ${Math.ceil(left / 60e3)}m.`);
      me.lastRob = now;
      if (vic.wallet < 100) { store.save(); return ctx.reply('They are broke, nothing to rob 😭'); }
      const si = (vic.inv || []).indexOf('shield');
      if (si >= 0) { vic.inv.splice(si, 1); store.save(); return ctx.reply('🛡️ Their Rob Shield blocked you! One shield used up.'); }
      if (Math.random() < 0.45) { const amt = Math.min(vic.wallet, ri(50, Math.max(60, Math.floor(vic.wallet * 0.3)))); vic.wallet -= amt; me.wallet += amt; store.save(); return ctx.reply(`🦹 You robbed *${fmt(amt)}* coins! 👛 ${fmt(me.wallet)}`); }
      const fine = Math.min(me.wallet, ri(100, 400)); me.wallet -= fine; store.save();
      await ctx.reply(`🚓 Caught! You paid a *${fmt(fine)}* coin fine. 👛 ${fmt(me.wallet)}`); } },
  { name: 'slots', aliases: ['slot'], cat: 'Economy', public: true, desc: 'Slot machine: .slots 100',
    async run(ctx) { const [, a] = acct(ctx); const bet = Math.floor(Number(ctx.args[0])) || 50;
      if (bet < 10) return ctx.reply('Minimum bet 10. .slots 100');
      if (bet > a.wallet) return ctx.reply(`Not enough in wallet (${fmt(a.wallet)}).`);
      const icons = ['🍒', '🍋', '🍇', '💎', '7️⃣', '⭐']; const r = [pick(icons), pick(icons), pick(icons)];
      let mult = 0; if (r[0] === r[1] && r[1] === r[2]) mult = r[0] === '7️⃣' ? 20 : 8; else if (r[0] === r[1] || r[1] === r[2] || r[0] === r[2]) mult = 2;
      const delta = mult ? bet * mult - bet : -bet; a.wallet += delta; store.save();
      await ctx.reply(`🎰 [ ${r.join(' | ')} ]\n${mult ? `🎉 *${mult}x* You won ${fmt(bet * mult)}!` : `💸 Lost ${fmt(bet)}.`}\n👛 Wallet: ${fmt(a.wallet)}`); } },
  { name: 'coinflip', aliases: ['cf', 'gamble'], cat: 'Economy', public: true, desc: 'Bet on a flip: .coinflip heads 100',
    async run(ctx) { const [, a] = acct(ctx); const side = (ctx.args[0] || '').toLowerCase(); const bet = Math.floor(Number(ctx.args[1])) || 50;
      if (!['heads', 'tails', 'h', 't'].includes(side)) return ctx.reply('.coinflip heads 100');
      if (bet < 10 || bet > a.wallet) return ctx.reply(`Bet 10–${fmt(a.wallet)}. .coinflip heads 100`);
      const got = Math.random() < 0.5 ? 'heads' : 'tails'; const win = side[0] === got[0];
      a.wallet += win ? bet : -bet; store.save();
      await ctx.reply(`🪙 *${got}!* ${win ? `🎉 +${fmt(bet)}` : `💸 -${fmt(bet)}`}\n👛 Wallet: ${fmt(a.wallet)}`); } },
  { name: 'dep', aliases: ['deposit'], cat: 'Economy', public: true, desc: 'Bank your coins: .dep 500 | .dep all',
    async run(ctx) { const [, a] = acct(ctx); const amt = (ctx.args[0] || '').toLowerCase() === 'all' ? a.wallet : Math.floor(Number(ctx.args[0]));
      if (!amt || amt <= 0 || amt > a.wallet) return ctx.reply(`.dep amount (wallet ${fmt(a.wallet)})`);
      a.wallet -= amt; a.bank += amt; store.save(); await ctx.reply(`🏦 Deposited ${fmt(amt)}. Bank: ${fmt(a.bank)} · Wallet: ${fmt(a.wallet)}`); } },
  { name: 'with', aliases: ['withdraw'], cat: 'Economy', public: true, desc: 'Withdraw from bank: .with 500 | .with all',
    async run(ctx) { const [, a] = acct(ctx); const amt = (ctx.args[0] || '').toLowerCase() === 'all' ? a.bank : Math.floor(Number(ctx.args[0]));
      if (!amt || amt <= 0 || amt > a.bank) return ctx.reply(`.with amount (bank ${fmt(a.bank)})`);
      a.bank -= amt; a.wallet += amt; store.save(); await ctx.reply(`👛 Withdrew ${fmt(amt)}. Wallet: ${fmt(a.wallet)} · Bank: ${fmt(a.bank)}`); } },
  { name: 'give', aliases: ['pay', 'transfer'], cat: 'Economy', public: true, desc: 'Send coins: .give @user 200',
    async run(ctx) { const [t] = getTargets(ctx); const nums = ctx.args.filter((x) => /^\d+$/.test(x)); const amt = Math.floor(Number(nums[nums.length - 1]));
      if (!t || !amt) return ctx.reply('.give @user 200');
      if (num(t) === num(ctx.player.jid)) return ctx.reply('You cannot give coins to yourself 😂');
      const [, me] = acct(ctx); const [, them] = acct(ctx, t);
      if (amt <= 0 || amt > me.wallet) return ctx.reply(`You have ${fmt(me.wallet)} in wallet.`);
      me.wallet -= amt; them.wallet += amt; store.save();
      await ctx.sock.sendMessage(ctx.jid, { text: `💸 Sent *${fmt(amt)}* coins to @${num(t)}`, mentions: [t] }, { quoted: ctx.msg }); } },
  { name: 'shop', cat: 'Economy', public: true, desc: 'Economy shop',
    async run(ctx) { await ctx.reply(`🛒 *VORTEX SHOP*\n\n${SHOP.map((i) => `${i.name} — ${fmt(i.price)} coins\n   ${ctx.config.prefix}buy ${i.id}`).join('\n')}`); } },
  { name: 'buy', cat: 'Economy', public: true, desc: 'Buy from shop: .buy shield',
    async run(ctx) { const item = SHOP.find((i) => i.id === (ctx.args[0] || '').toLowerCase());
      if (!item) return ctx.reply(`.buy ${SHOP.map((i) => i.id).join(' | ')}`);
      const [, a] = acct(ctx); if (a.wallet < item.price) return ctx.reply(`Need ${fmt(item.price)}, you have ${fmt(a.wallet)}.`);
      a.wallet -= item.price; a.inv = a.inv || []; a.inv.push(item.id); store.save();
      await ctx.reply(`✅ Bought ${item.name} for ${fmt(item.price)}. 👛 ${fmt(a.wallet)}`); } },
  { name: 'inv', aliases: ['inventory'], cat: 'Economy', public: true, desc: 'Your items',
    async run(ctx) { const [, a] = acct(ctx); const items = (a.inv || []).map((id) => SHOP.find((i) => i.id === id)?.name || id);
      await ctx.reply(items.length ? `🎒 *Inventory*\n${items.join('\n')}` : '🎒 Empty. Try .shop'); } },
  { name: 'rich', aliases: ['econlb', 'networth'], cat: 'Economy', public: true, desc: 'Richest players',
    async run(ctx) { store.db.economy = store.db.economy || {};
      const rows = Object.entries(store.db.economy).map(([id, a]) => ({ id, name: a.name || id, net: (a.wallet || 0) + (a.bank || 0) })).sort((x, y) => y.net - x.net).slice(0, 10);
      if (!rows.length) return ctx.reply('No economy players yet. .daily to start.');
      await ctx.sock.sendMessage(ctx.jid, { text: `🏆 *RICHEST*\n\n${rows.map((r, i) => `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} @${r.id} — ${fmt(r.net)}`).join('\n')}`, mentions: rows.map((r) => `${r.id}@s.whatsapp.net`) }, { quoted: ctx.msg }); } },
];

// ---------------- fun ----------------
const EIGHT = ['Yes, definitely.', 'No way.', 'Ask again later.', 'Signs point to yes.', 'Very doubtful.', 'It is certain.', 'Most likely.', 'Don\'t count on it.', 'Outlook good.', 'My reply is no.'];
const COMPLIMENTS = ['You light up every chat you enter ✨', 'Your aura is unmatched.', 'Main character energy, always.', 'You make hard things look easy.', 'Certified fresh, no debate.'];
const ROASTS = ['Your Wi-Fi has more personality than your takes 😂', 'You bring everyone joy — when you log off.', 'Even your shadow left you on read.', 'You are proof that evolution can go in reverse.', 'Your secrets are safe with me. I never listen anyway.'];
const PICKUP = ['Are you a magician? Every time I look at you, everyone else disappears.', 'Do you have a map? I keep getting lost in your eyes.', 'Is your name Google? You have everything I\'ve been searching for.', 'Are you Wi-Fi? Because I\'m feeling the connection.'];
const TRUTHS = ['What is your most embarrassing moment?', 'Who was your first crush?', 'What is a secret you have never told anyone here?', 'What is the worst lie you ever told?'];
const DARES = ['Send a voice note singing your favourite song.', 'Text your crush "hi" and screenshot the reply.', 'Change your profile picture to a funny face for 1 hour.', 'Speak in an accent for the next 10 messages.'];
const WYR = ['Would you rather always whisper or always shout?', 'Would you rather fight 1 horse-sized duck or 100 duck-sized horses?', 'Would you rather know when you die or how you die?', 'Would you rather be rich and unknown or famous and broke?'];
const ADVICE = ['Start before you feel ready.', 'Small daily progress beats rare big effort.', 'Protect your sleep like money.', 'Say no to protect your yes.', 'Done is better than perfect.'];

const targetName = (ctx) => { const [t] = getTargets(ctx); return t ? `@${num(t)}` : (ctx.text || ctx.player.name); };
const funCmds = [
  { name: '8ball', aliases: ['eightball'], cat: 'Fun', public: true, desc: 'Magic 8-ball: .8ball will I pass?',
    async run(ctx) { if (!ctx.text) return ctx.reply('.8ball your question'); await ctx.reply(`🎱 ${pick(EIGHT)}`); } },
  { name: 'compliment', cat: 'Fun', public: true, desc: 'Compliment someone: .compliment @user',
    async run(ctx) { const [t] = getTargets(ctx); await ctx.sock.sendMessage(ctx.jid, { text: `💐 ${targetName(ctx)} — ${pick(COMPLIMENTS)}`, mentions: t ? [t] : [] }, { quoted: ctx.msg }); } },
  { name: 'roast', cat: 'Fun', public: true, desc: 'Light roast: .roast @user',
    async run(ctx) { const [t] = getTargets(ctx); await ctx.sock.sendMessage(ctx.jid, { text: `🔥 ${targetName(ctx)} — ${pick(ROASTS)}`, mentions: t ? [t] : [] }, { quoted: ctx.msg }); } },
  { name: 'pickupline', aliases: ['flirt'], cat: 'Fun', public: true, desc: 'A pickup line',
    async run(ctx) { await ctx.reply(`😏 ${pick(PICKUP)}`); } },
  { name: 'ship', cat: 'Fun', public: true, desc: 'Ship two people: .ship @a @b',
    async run(ctx) { const ts = getTargets(ctx); const a = ts[0] ? `@${num(ts[0])}` : (ctx.args[0] || ctx.player.name); const b = ts[1] ? `@${num(ts[1])}` : (ctx.args[1] || 'someone');
      const pct = ri(0, 100); const bar = '█'.repeat(Math.round(pct / 10)) + '░'.repeat(10 - Math.round(pct / 10));
      await ctx.sock.sendMessage(ctx.jid, { text: `💘 ${a} ❤️ ${b}\n[${bar}] *${pct}%*\n${pct > 80 ? 'Soulmates!' : pct > 50 ? 'It could work 👀' : 'Friendzone loading 😭'}`, mentions: ts }, { quoted: ctx.msg }); } },
  { name: 'rate', cat: 'Fun', public: true, desc: 'Rate someone/something: .rate @user',
    async run(ctx) { const [t] = getTargets(ctx); await ctx.sock.sendMessage(ctx.jid, { text: `⭐ ${targetName(ctx)}: *${ri(1, 10)}/10*`, mentions: t ? [t] : [] }, { quoted: ctx.msg }); } },
  { name: 'truthordare', aliases: ['tod', 'truth', 'dare'], cat: 'Fun', public: true, desc: 'Truth or dare: .truthordare | .truth | .dare',
    async run(ctx) { const cmd = (ctx.msg.message?.conversation || ctx.msg.message?.extendedTextMessage?.text || '').toLowerCase();
      const isTruth = cmd.includes('truth') && !cmd.includes('truthordare') ? true : cmd.includes('dare') && !cmd.includes('truthordare') ? false : Math.random() < 0.5;
      await ctx.reply(isTruth ? `🤔 *Truth:* ${pick(TRUTHS)}` : `😈 *Dare:* ${pick(DARES)}`); } },
  { name: 'wyr', aliases: ['wouldyourather'], cat: 'Fun', public: true, desc: 'Would you rather',
    async run(ctx) { await ctx.reply(`🤷 ${pick(WYR)}`); } },
  { name: 'advice', cat: 'Fun', public: true, desc: 'A piece of advice',
    async run(ctx) { await ctx.reply(`💡 ${pick(ADVICE)}`); } },
  { name: 'dadjoke', cat: 'Fun', public: true, desc: 'A dad joke',
    async run(ctx) { try { const j = await getJSON('https://icanhazdadjoke.com/'); await ctx.reply(`😂 ${j.joke}`); } catch { await ctx.reply('😂 I used to hate facial hair, but then it grew on me.'); } } },
];

// ---------------- rps + tic-tac-toe vs bot ----------------
const tttGames = new Map();
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const winner = (b) => { for (const [x,y,z] of LINES) if (b[x] && b[x] === b[y] && b[y] === b[z]) return b[x]; return b.every(Boolean) ? 'draw' : null; };
const boardText = (b) => [0,1,2].map((r) => [0,1,2].map((c) => b[r*3+c] || String(r*3+c+1)).join(' | ')).join('\n--+---+--\n');
function botMove(b) {
  for (const sym of ['⭕', '❌']) for (const line of LINES) { const cells = line.map((i) => b[i]); if (cells.filter((c) => c === sym).length === 2 && cells.includes(null)) return line[cells.indexOf(null)]; }
  if (!b[4]) return 4; const free = b.map((v,i)=>v?null:i).filter((v)=>v!==null); return pick(free);
}
const gameCmds = [
  { name: 'rps', cat: 'Games', public: true, desc: 'Rock paper scissors: .rps rock',
    async run(ctx) { const mine = (ctx.args[0] || '').toLowerCase(); const opts = ['rock', 'paper', 'scissors'];
      if (!opts.includes(mine)) return ctx.reply('.rps rock | paper | scissors');
      const bot = pick(opts); const beats = { rock: 'scissors', paper: 'rock', scissors: 'paper' };
      const emoji = { rock: '🪨', paper: '📄', scissors: '✂️' };
      await ctx.reply(`${emoji[mine]} vs ${emoji[bot]}\n${mine === bot ? '🤝 Draw!' : beats[mine] === bot ? '🎉 You win!' : '🤖 Bot wins!'}`); } },
  { name: 'ttt', aliases: ['tictactoe'], cat: 'Games', public: true, desc: 'Tic-tac-toe vs bot: .ttt then .ttt 1-9',
    async run(ctx) { const key = `${ctx.jid}:${num(ctx.player.jid)}`; const arg = (ctx.args[0] || '').toLowerCase();
      if (arg === 'reset' || arg === 'end') { tttGames.delete(key); return ctx.reply('🛑 Tic-tac-toe reset.'); }
      let b = tttGames.get(key);
      if (b && arg && !/^[1-9]$/.test(arg)) return ctx.reply(`Pick a square 1-9, or ${ctx.config.prefix}ttt reset:\n\n${boardText(b)}`);
      if (!b) { b = Array(9).fill(null); tttGames.set(key, b); return ctx.reply(`❌ You are X. Pick a square:\n\n${boardText(b)}\n\n${ctx.config.prefix}ttt <1-9>`); }
      const i = Number(arg) - 1; if (b[i]) return ctx.reply(`Taken.\n\n${boardText(b)}`);
      b[i] = '❌'; let w = winner(b);
      if (!w) { b[botMove(b)] = '⭕'; w = winner(b); }
      if (w) tttGames.delete(key);
      await ctx.reply(`${boardText(b)}\n\n${w === '❌' ? '🎉 You win!' : w === '⭕' ? '🤖 Bot wins!' : w === 'draw' ? '🤝 Draw!' : 'Your move: ' + ctx.config.prefix + 'ttt <1-9>'}`); } },
];

// ---------------- anime / search / religion / sports / tools ----------------
const ANIME_QUOTES = [
  ['Hard work is worthless for those that don\'t believe in themselves.', 'Naruto Uzumaki'],
  ['A lesson without pain is meaningless.', 'Edward Elric'],
  ['Whatever you lose, you\'ll find it again. But what you throw away you\'ll never get back.', 'Kenshin Himura'],
  ['People\'s lives don\'t end when they die. It ends when they lose faith.', 'Itachi Uchiha'],
  ['If you don\'t take risks, you can\'t create a future.', 'Monkey D. Luffy'],
];
const LEAGUES = { epl: [4328, 'Premier League'], laliga: [4335, 'La Liga'], seriea: [4332, 'Serie A'], bundesliga: [4331, 'Bundesliga'], ligue1: [4334, 'Ligue 1'] };
const searchCmds = [
  { name: 'animequote', aliases: ['aquotes'], cat: 'Anime', public: true, desc: 'Random anime quote',
    async run(ctx) { const [q, who] = pick(ANIME_QUOTES); await ctx.reply(`🌸 _${q}_\n— *${who}*`); } },
  { name: 'anime', cat: 'Anime', public: true, desc: 'Search anime: .anime naruto',
    async run(ctx) { if (!ctx.text) return ctx.reply('.anime naruto');
      const d = await getJSON(`https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(ctx.text)}&page[limit]=1`); const a = d.data?.[0]?.attributes;
      if (!a) return ctx.reply('No anime found.');
      const cap = `🌸 *${a.canonicalTitle}* (${(a.startDate || '?').slice(0, 4)})\n⭐ ${a.averageRating || '-'} · ${a.episodeCount || '?'} eps · ${a.status}\n\n${(a.synopsis || '').slice(0, 600)}\n\nhttps://kitsu.io/anime/${a.slug}`;
      try { await ctx.sock.sendMessage(ctx.jid, { image: await getBuffer(a.posterImage?.medium || a.posterImage?.original), caption: cap }, { quoted: ctx.msg }); } catch { await ctx.reply(cap); } } },
  { name: 'manga', cat: 'Anime', public: true, desc: 'Search manga: .manga berserk',
    async run(ctx) { if (!ctx.text) return ctx.reply('.manga berserk');
      const d = await getJSON(`https://kitsu.io/api/edge/manga?filter[text]=${encodeURIComponent(ctx.text)}&page[limit]=1`); const a = d.data?.[0]?.attributes;
      if (!a) return ctx.reply('No manga found.');
      await ctx.reply(`📖 *${a.canonicalTitle}*\n⭐ ${a.averageRating || '-'} · ${a.chapterCount || '?'} chapters · ${a.status}\n\n${(a.synopsis || '').slice(0, 600)}\n\nhttps://kitsu.io/manga/${a.slug}`); } },
  { name: 'animerec', aliases: ['animerecommend'], cat: 'Anime', public: true, desc: 'Top anime recommendation',
    async run(ctx) { const d = await getJSON('https://kitsu.io/api/edge/anime?sort=-averageRating&page[limit]=20'); const a = pick(d.data || [])?.attributes;
      if (!a) return ctx.reply('Try again later.'); await ctx.reply(`🌸 Try *${a.canonicalTitle}* ⭐${a.averageRating || '-'}\n${(a.synopsis || '').slice(0, 400)}\nhttps://kitsu.io/anime/${a.slug}`); } },
  { name: 'bible', cat: 'Search', public: true, desc: 'Bible verse: .bible john 3:16 (blank = random-ish John 3:16)',
    async run(ctx) { const ref = ctx.text || pick(['john 3:16', 'psalms 23:1', 'proverbs 3:5', 'philippians 4:13', 'isaiah 41:10']);
      let d; try { d = await getJSON(`https://bible-api.com/${encodeURIComponent(ref)}`); } catch { return ctx.reply('Verse not found. Try .bible john 3:16'); }
      await ctx.reply(`✝️ *${d.reference}*\n\n${(d.text || '').trim().slice(0, 3000)}`); } },
  { name: 'quran', cat: 'Search', public: true, desc: 'Quran verse: .quran 2:255 (blank = random)',
    async run(ctx) { const ref = ctx.args[0] && /^\d+:\d+$/.test(ctx.args[0]) ? ctx.args[0] : null;
      const url = ref ? `https://api.alquran.cloud/v1/ayah/${ref}/en.asad` : `https://api.alquran.cloud/v1/ayah/${ri(1, 6236)}/en.asad`;
      let d; try { d = await getJSON(url); } catch { return ctx.reply('Verse not found. Try .quran 2:255'); } const a = d.data;
      await ctx.reply(`☪️ *${a.surah.englishName} ${a.surah.number}:${a.numberInSurah}*\n\n${a.text}`); } },
  { name: 'currency', aliases: ['forex', 'convert'], cat: 'Tools', public: true, desc: 'Convert money: .currency 100 usd ngn',
    async run(ctx) { const amt = Number(ctx.args[0]); const from = (ctx.args[1] || 'usd').toUpperCase(); const to = (ctx.args[2] || 'ngn').toUpperCase();
      if (!amt) return ctx.reply('.currency 100 usd ngn');
      const d = await getJSON(`https://open.er-api.com/v6/latest/${from}`);
      const rate = d.rates?.[to];
      if (!rate) return ctx.reply(`Cannot convert ${from} to ${to}. Check the currency codes (e.g. usd, eur, gbp, ngn).`);
      await ctx.reply(`💱 ${fmt(amt)} ${from} = *${fmt(Math.round(amt * rate * 100) / 100)} ${to}*\n1 ${from} = ${rate} ${to}`); } },
  { name: 'book', cat: 'Search', public: true, desc: 'Search a book: .book atomic habits',
    async run(ctx) { if (!ctx.text) return ctx.reply('.book title');
      const d = await getJSON(`https://openlibrary.org/search.json?limit=1&q=${encodeURIComponent(ctx.text)}`); const b = d.docs?.[0];
      if (!b) return ctx.reply('No book found.');
      await ctx.reply(`📚 *${b.title}*\n✍️ ${(b.author_name || []).join(', ')}\n📅 ${b.first_publish_year || '?'}\n🔗 https://openlibrary.org${b.key}`); } },
  { name: 'npm', cat: 'Search', public: true, desc: 'npm package: .npm express',
    async run(ctx) { if (!ctx.args[0]) return ctx.reply('.npm package');
      let d; try { d = await getJSON(`https://registry.npmjs.org/${encodeURIComponent(ctx.args[0])}/latest`); } catch { return ctx.reply('Package not found on npm.'); }
      await ctx.reply(`📦 *${d.name}* v${d.version}\n${d.description || ''}\n🔗 https://www.npmjs.com/package/${d.name}`); } },
  { name: 'genusername', aliases: ['usernamegen'], cat: 'Tools', public: true, desc: 'Generate usernames: .genusername tee',
    async run(ctx) { const base = (ctx.args[0] || 'vortex').replace(/\W/g, '').toLowerCase();
      const out = Array.from({ length: 8 }, () => `${pick(['x', 'its', 'the', 'mr', ''])}${base}${pick(['_', '.', ''])}${ri(1, 999)}${pick(['', 'x', 'ng', 'ofc'])}`);
      await ctx.reply(`👤 *Usernames*\n${out.join('\n')}`); } },
  { name: 'standings', aliases: ['table'], cat: 'Sports', public: true, desc: 'League table: .standings epl | laliga | seriea | bundesliga | ligue1',
    async run(ctx) { const [id, label] = LEAGUES[(ctx.args[0] || 'epl').toLowerCase()] || LEAGUES.epl;
      const d = await getJSON(`https://www.thesportsdb.com/api/v1/json/123/lookuptable.php?l=${id}`);
      const rows = (d.table || []).slice(0, 10); if (!rows.length) return ctx.reply('Table unavailable right now.');
      await ctx.reply(`⚽ *${label}* (top ${rows.length})\n\n${rows.map((r) => `${r.intRank}. ${r.strTeam} — ${r.intPoints}pts (${r.intPlayed} played)`).join('\n')}`); } },
  { name: 'matches', aliases: ['fixtures'], cat: 'Sports', public: true, desc: 'Upcoming matches: .matches epl',
    async run(ctx) { const [id, label] = LEAGUES[(ctx.args[0] || 'epl').toLowerCase()] || LEAGUES.epl;
      const d = await getJSON(`https://www.thesportsdb.com/api/v1/json/123/eventsnextleague.php?id=${id}`);
      const rows = (d.events || []).slice(0, 8); if (!rows.length) return ctx.reply('No upcoming matches found.');
      await ctx.reply(`⚽ *${label} upcoming*\n\n${rows.map((e) => `${e.dateEvent} · ${e.strEvent}`).join('\n')}`); } },
  { name: 'getgrouppp', aliases: ['grouppp', 'gpp'], cat: 'Group', public: true, desc: 'Get this group\'s profile picture',
    async run(ctx) { if (!ctx.isGroup) return ctx.reply('Use this in a group.');
      let url; try { url = await ctx.sock.profilePictureUrl(ctx.jid, 'image'); } catch { return ctx.reply('No group picture, or privacy settings hide it.'); }
      if (!url) return ctx.reply('No group picture, or privacy settings hide it.');
      try { await ctx.sock.sendMessage(ctx.jid, { image: await getBuffer(url), caption: '🖼️ Group profile picture' }, { quoted: ctx.msg }); } catch { await ctx.reply('Could not fetch the group picture right now.'); } } },
];

module.exports = { commands: [...economyCmds, ...funCmds, ...gameCmds, ...searchCmds] };
