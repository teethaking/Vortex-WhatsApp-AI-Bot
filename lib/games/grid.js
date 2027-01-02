const words = require('../words');
const { tag, num } = require('./engine');

// Word Grid (from Tee's reference video, Jan 2): a 10x10 letter grid hides
// 14 words. The caption lists them masked (first letter + dashes); players
// type a word in chat to claim it, +10 aura each, and the bot reposts the
// grid image with a line through every found word plus the updated list.
// Wrong words get silence — normal chat is never interrupted.

const SIZE = 10;
const LENGTHS = [3, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 9, 10];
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
// Direction quota for every puzzle (Tee, Jan 2: boards came out all
// horizontal). Random directions self-reinforce — once early long words go
// horizontal, vertical/diagonal placements keep failing crossing letters —
// so each puzzle gets a fixed balanced plan instead: 5 horizontal,
// 5 vertical, 4 diagonal, all 8 directions present, reverses included.
const DIR_PLAN = [
  [0, 1], [0, 1], [0, 1], [0, -1], [0, -1], // horizontal: 3 forward, 2 reverse
  [1, 0], [1, 0], [1, 0], [-1, 0], [-1, 0], // vertical: 3 down, 2 up
  [1, 1], [1, -1], [-1, -1], [-1, 1], // diagonal: one each way
];
const LINE_COLOURS = ['#ff5d8f', '#ffb340', '#4ade80', '#38bdf8', '#c084fc', '#facc15', '#fb7185', '#34d399', '#60a5fa', '#f472b6'];
const FILL = 'etaoinsrhlducmfwygpbvkxjqz';

const rand = (n) => Math.floor(Math.random() * n);
const pickFrom = (list) => list[rand(list.length)];
const shuffled = (list) => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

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

/**
 * Assign the direction plan to the chosen words. Diagonals go to words of
 * 6 letters or fewer (a 9/10-letter diagonal has almost nowhere to sit);
 * the rest share the horizontal/vertical slots. Returns jobs longest-first.
 */
function planJobs(chosen) {
  const diagSlots = shuffled(DIR_PLAN.filter(([dr, dc]) => dr && dc));
  const straightSlots = shuffled(DIR_PLAN.filter(([dr, dc]) => !dr || !dc));
  const diagWords = shuffled(chosen.filter((w) => w.length <= 6)).slice(0, diagSlots.length);
  const jobs = [];
  for (const word of chosen) {
    const slot = diagWords.includes(word) ? diagSlots.pop() : straightSlots.pop();
    jobs.push({ word, dr: slot[0], dc: slot[1] });
  }
  return jobs.sort((a, b) => b.word.length - a.word.length);
}

/** Every spot where `job` fits on `grid` (crossings must agree), fewest crossings first. */
function spotsFor(grid, { word, dr, dc }) {
  const spots = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const endR = r + dr * (word.length - 1);
      const endC = c + dc * (word.length - 1);
      if (endR < 0 || endR >= SIZE || endC < 0 || endC >= SIZE) continue;
      let crossings = 0;
      let fits = true;
      for (let i = 0; i < word.length; i++) {
        const cell = grid[r + dr * i][c + dc * i];
        if (cell && cell !== word[i]) { fits = false; break; }
        if (cell) crossings++;
      }
      if (fits) spots.push({ word, r, c, dr, dc, crossings });
    }
  }
  // Prefer open ground (keeps later words placeable), shuffled within a tier
  // so boards do not all hug the same corner.
  return shuffled(spots).sort((a, b) => a.crossings - b.crossings);
}

/** Place every word on its planned direction (backtracking), fill the rest. */
function buildPuzzle() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const chosen = chooseWords();
    if (!chosen) continue;
    const jobs = planJobs(chosen);
    const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(''));
    const placed = [];
    let budget = 4000; // backtrack nodes per attempt, then fresh words
    const place = (i) => {
      if (i === jobs.length) return true;
      if (budget-- <= 0) return false;
      for (const spot of spotsFor(grid, jobs[i])) {
        const written = [];
        for (let k = 0; k < spot.word.length; k++) {
          const r = spot.r + spot.dr * k;
          const c = spot.c + spot.dc * k;
          if (!grid[r][c]) { grid[r][c] = spot.word[k]; written.push([r, c]); }
        }
        placed.push(spot);
        if (place(i + 1)) return true;
        placed.pop();
        for (const [r, c] of written) grid[r][c] = '';
        if (budget <= 0) return false;
      }
      return false;
    };
    if (!place(0)) continue;
    for (const p of placed) delete p.crossings;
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

// Same 90px cells as the 8x8 board, so the 10x10 image is 972px square and
// letters stay the same size on WhatsApp — bigger board, no smaller text.
const CELL = 90;
const PAD = 36;
const centre = (r, c) => [PAD + c * CELL + CELL / 2, PAD + r * CELL + CELL / 2];
/** Strike line through a placed word: first-letter centre to last-letter centre, any direction. */
const strikeLine = (p) => [
  ...centre(p.r, p.c),
  ...centre(p.r + p.dr * (p.word.length - 1), p.c + p.dc * (p.word.length - 1)),
];

/** Dark grid image with a coloured line through each found word. Null if sharp is missing. */
async function renderImage(g) {
  let sharp;
  try {
    sharp = require('sharp');
  } catch {
    return null;
  }
  const cell = CELL;
  const pad = PAD;
  const size = pad * 2 + cell * SIZE;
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
    const [x1, y1, x2, y2] = strikeLine(p);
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
  desc: '14 words hide in a 10x10 letter grid — across, down, diagonal and backwards. Type a word to claim it, +10 aura each.',
  how: 'Start with *.grid*, then just type the words you spot in chat. Words run across, down, diagonal and backwards. Everyone plays together.',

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
    if (!/^[a-z]{3,10}$/.test(word)) return; // normal chat, ignore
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
    const left = g.placed ? g.placed.filter((p) => !p.foundBy).length : LENGTHS.length;
    return `${left} words left`;
  },

  _test: { buildPuzzle, caption, renderImage, mask, SIZE, LENGTHS, DIR_PLAN, planJobs, strikeLine, CELL },
};
