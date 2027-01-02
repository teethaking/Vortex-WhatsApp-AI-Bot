const words = require('../words');
const { tag, num } = require('./engine');

// Word Grid (from Tee's reference video, Jan 2): an 8x8 letter grid hides
// 10 words. The caption lists them masked (first letter + dashes); players
// type a word in chat to claim it, +10 aura each, and the bot reposts the
// grid image with a line through every found word plus the updated list.
// Wrong words get silence — normal chat is never interrupted.

const SIZE = 8;
const LENGTHS = [3, 3, 3, 4, 5, 5, 6, 7, 7, 8];
// assets/words.json `common` starts at 4 letters, so 3-letter answers are curated.
const THREE = (
  'aid air ant ape arm art ash ask bad bag bar bat bay bed bee beg bet big bit box boy bus buy ' +
  'cab can cap car cat cow cry cup cut dad day den dew did die dig dim dog dot dry due ear eat egg ' +
  'elf elm end era eve eye fan far fat fee few fig fin fir fit fix flu fly fog for fox fry fun fur ' +
  'gap gas gem get gig god gold got gum gun guy gym ham has hat hay hen her hid hip his hit hog hop ' +
  'hot how hub hug hut ice ill ink inn ion its jam jar jaw jet job joy jug keg ken key kid kin kit ' +
  'lab lad lag lap law lay led leg let lid lie lip lit log lot low mad man map mat may men met mix ' +
  'mob mom mop mud mug nap net new nil nod nor not now nut oak oar oat odd off oil old one orb ore ' +
  'our out owl own pad pal pan pap par pat paw pay pea peg pen pep per pet pie pig pin pit ply pod ' +
  'pop pot pro pry pub pug pun pup put rag ram ran rap rat raw ray red rib rid rig rim rip rob rod ' +
  'rot row rub rug rum run rut sad sag sal sap sat saw say sea see set sew she shy sin sip sir sit ' +
  'six ski sky sly sob sod son sop sow soy spa spy sty sub sue sum sun tab tad tag tam tan tap tar ' +
  'tax tea ten the thy tic tie tin tip toe tog ton too top tot tow toy try tub tug two use van vat ' +
  'vet via vow wad wag war was wax way web wed wet who why wig win wit wok won yak yam yap yaw yea ' +
  'yen yes yet yew yid yin yip yob yon you zap zen zig zip zoo'
).split(' ').filter((w) => w.length === 3);
const DIRS = [[0, 1], [1, 0], [1, 1], [1, -1], [0, -1], [-1, 0], [-1, -1], [-1, 1]];
const LINE_COLOURS = ['#ff5d8f', '#ffb340', '#4ade80', '#38bdf8', '#c084fc', '#facc15', '#fb7185', '#34d399', '#60a5fa', '#f472b6'];
const FILL = 'etaoinsrhlducmfwygpbvkxjqz';

const rand = (n) => Math.floor(Math.random() * n);
const pickFrom = (list) => list[rand(list.length)];

function chooseWords() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const chosen = [];
    for (const len of LENGTHS) {
      const w = len === 3 ? pickFrom(THREE) : words.pick(len);
      if (!w || chosen.includes(w)) break;
      // No word hiding inside another: finding APPLE must not also spell APP.
      if (chosen.some((c) => c.includes(w) || w.includes(c))) break;
      chosen.push(w);
    }
    if (chosen.length === LENGTHS.length) return chosen;
  }
  return null;
}

/** Place every word (8 directions, crossings must agree), fill the rest. */
function buildPuzzle() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const chosen = chooseWords();
    if (!chosen) continue;
    const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(''));
    const placed = [];
    let ok = true;
    // Longest first: the 8-letter word is the hardest to fit.
    for (const word of [...chosen].sort((a, b) => b.length - a.length)) {
      let spot = null;
      for (let tries = 0; tries < 300 && !spot; tries++) {
        const [dr, dc] = pickFrom(DIRS);
        const r = rand(SIZE);
        const c = rand(SIZE);
        const endR = r + dr * (word.length - 1);
        const endC = c + dc * (word.length - 1);
        if (endR < 0 || endR >= SIZE || endC < 0 || endC >= SIZE) continue;
        let fits = true;
        for (let i = 0; i < word.length; i++) {
          const cell = grid[r + dr * i][c + dc * i];
          if (cell && cell !== word[i]) { fits = false; break; }
        }
        if (fits) spot = { word, r, c, dr, dc };
      }
      if (!spot) { ok = false; break; }
      for (let i = 0; i < word.length; i++) grid[spot.r + spot.dr * i][spot.c + spot.dc * i] = word[i];
      placed.push(spot);
    }
    if (!ok) continue;
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        if (!grid[r][c]) grid[r][c] = FILL[rand(FILL.length)];
      }
    }
    // Caption order like the video: shortest first.
    placed.sort((a, b) => a.word.length - b.word.length || a.word.localeCompare(b.word));
    return { grid, placed };
  }
  return null;
}

const mask = (w) => w[0].toUpperCase() + '_'.repeat(w.length - 1);

function caption(g, lastFound) {
  const left = g.placed.filter((p) => !p.foundBy).length;
  const lines = ['🔍 *Word Grid* — find the hidden words!'];
  if (lastFound) lines.push(`Last found: *${lastFound.word.toUpperCase()}* by ${tag(lastFound.foundBy)}`);
  lines.push('');
  for (const p of g.placed) {
    lines.push(p.foundBy ? `✓ ${p.word.toUpperCase()}` : `○ ${mask(p.word)}`);
  }
  lines.push('', `☆ ${left} word${left === 1 ? '' : 's'} left · type a word to claim it (+10 aura)`);
  return lines.join('\n');
}

function textGrid(g) {
  return g.grid.map((row) => row.map((ch) => ch.toUpperCase()).join(' ')).join('\n');
}

/** Dark grid image with a coloured line through each found word. Null if sharp is missing. */
async function renderImage(g) {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    return null;
  }
  const cell = 90;
  const pad = 36;
  const size = pad * 2 + cell * SIZE;
  const centre = (r, c) => [pad + c * cell + cell / 2, pad + r * cell + cell / 2];
  let cells = '';
  let letters = '';
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const x = pad + c * cell;
      const y = pad + r * cell;
      cells += `<rect x="${x + 3}" y="${y + 3}" width="${cell - 6}" height="${cell - 6}" rx="14" fill="#1f2430"/>`;
      const [cx, cy] = centre(r, c);
      letters += `<text x="${cx}" y="${cy}" font-family="DejaVu Sans, Arial, sans-serif" font-size="44" font-weight="bold" fill="#f3f4f6" text-anchor="middle" dominant-baseline="central">${g.grid[r][c].toUpperCase()}</text>`;
    }
  }
  let lines = '';
  g.placed.forEach((p, i) => {
    if (!p.foundBy) return;
    const [x1, y1] = centre(p.r, p.c);
    const [x2, y2] = centre(p.r + p.dr * (p.word.length - 1), p.c + p.dc * (p.word.length - 1));
    lines += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${LINE_COLOURS[i % LINE_COLOURS.length]}" stroke-width="9" stroke-linecap="round" opacity="0.9"/>`;
  });
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">` +
    `<rect width="${size}" height="${size}" fill="#11141c"/>${cells}${lines}${letters}</svg>`;
  try {
    return await sharp(Buffer.from(svg)).png().toBuffer();
  } catch (e) {
    console.error('grid image failed:', e.message);
    return null;
  }
}

async function postBoard(g, lastFound, mentions = []) {
  const image = await renderImage(g);
  if (image) {
    return g.sock
      .sendMessage(g.jid, { image, caption: caption(g, lastFound), mentions })
      .catch((e) => console.error('grid board failed:', e.message));
  }
  // No sharp on this host: the same board as text, nothing else changes.
  return g.say('```\n' + textGrid(g) + '\n```\n' + caption(g, lastFound), mentions);
}

function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

module.exports = {
  id: 'grid',
  title: 'Word Grid',
  desc: '10 words hide in an 8x8 letter grid. Type a word to claim it, +10 aura each.',
  how: 'Start with *.grid*, then just type the words you spot in chat. Everyone plays together.',

  async start(g) {
    const puzzle = buildPuzzle();
    if (!puzzle) return g.say('Could not build a grid just now, try again.');
    g.grid = puzzle.grid;
    g.placed = puzzle.placed;
    g.players = new Map(); // number -> { player, words }
    await postBoard(g, null);
  },

  async onText(g, ctx, text) {
    const word = text.trim().toLowerCase().replace(/[!.,]+$/, '');
    if (!/^[a-z]{3,8}$/.test(word)) return; // normal chat, ignore
    const hit = g.placed.find((p) => p.word === word && !p.foundBy);
    if (!hit) return; // wrong or already found: silence, discreet
    hit.foundBy = ctx.player;
    // Clean the GC like the reference: a claimed guess is deleted (best
    // effort - needs the bot account to be a group admin; silent if not).
    // Wrong guesses are normal chat and are never touched.
    if (ctx.isGroup && ctx.msg?.key) {
      g.sock.sendMessage(g.jid, { delete: ctx.msg.key }).catch(() => {});
    }
    const key = num(ctx.player.jid);
    const row = g.players.get(key) || { player: ctx.player, words: 0 };
    row.player = ctx.player;
    row.words += 1;
    g.players.set(key, row);
    g.score(ctx.player, 10);

    const left = g.placed.filter((p) => !p.foundBy).length;
    await g.say(
      `🎉 ${tag(ctx.player)} found *${word.toUpperCase()}*\nReward: +10 aura`,
      [ctx.player.jid]
    );
    if (left > 0) return postBoard(g, hit, [ctx.player.jid]);

    // Complete: final board image + summary with time and every player.
    const rows = [...g.players.values()].sort((a, b) => b.words - a.words);
    if (rows[0]) g.score(rows[0].player, 0, true);
    const summary =
      `🏆 *Word Grid complete*\nAll ${g.placed.length} hidden words have been found\n` +
      `⏱️ Time taken: ${fmtTime(Date.now() - g.startedAt)}\n\nPlayers:\n` +
      rows.map((r) => `${tag(r.player)} — ${r.words} word${r.words === 1 ? '' : 's'} · +${r.words * 10} aura`).join('\n');
    const mentions = rows.map((r) => r.player.jid);
    const image = await renderImage(g);
    if (image) {
      await g.sock
        .sendMessage(g.jid, { image, caption: summary, mentions })
        .catch((e) => console.error('grid summary failed:', e.message));
    } else {
      await g.say('```\n' + textGrid(g) + '\n```\n' + summary, mentions);
    }
    return g.end();
  },

  reveal(g) {
    return g.placed.filter((p) => !p.foundBy).map((p) => p.word.toUpperCase()).join(', ') || 'all found';
  },

  status(g) {
    const left = g.placed ? g.placed.filter((p) => !p.foundBy).length : 10;
    return `${left} words left`;
  },

  _test: { buildPuzzle, caption, renderImage, mask, SIZE, LENGTHS },
};
