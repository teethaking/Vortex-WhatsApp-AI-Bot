const fs = require('fs');
const path = require('path');
const store = require('../lib/store');
const config = require('../config');

// Bundled Vortex logo (ships with the repo, survives redeploys). The owner can
// override it with .setmenu, which saves a custom image to data/menu.jpg.
const BUNDLED_LOGO = path.join(__dirname, '..', 'assets', 'vortex-logo.jpg');

const started = Date.now();

function uptime() {
  let s = Math.floor((Date.now() - started) / 1000);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60);
  return [d && `${d}d`, h && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}

// Menu sections: display name, icon, and which command categories (cmd.cat) belong to it.
const SECTIONS = [
  { name: 'Stickers', icon: '🎨', cats: ['Sticker'] },
  { name: 'Downloader', icon: '📥', cats: ['Download'] },
  { name: 'Music', icon: '🎵', cats: ['Music'] },
  { name: 'Games', icon: '🎮', cats: ['Games'] },
  { name: 'Economy', icon: '💰', cats: ['Economy'] },
  { name: 'Fun', icon: '😂', cats: ['Fun'] },
  { name: 'Anime', icon: '🌸', cats: ['Anime'] },
  { name: 'Sports', icon: '⚽', cats: ['Sports'] },
  { name: 'Search', icon: '🔎', cats: ['Search'] },
  { name: 'Voice', icon: '🗣️', cats: ['Tts'] },
  { name: 'AI', icon: '🤖', cats: ['AI'] },
  { name: 'Group', icon: '👥', cats: ['Group', 'Groupmgmt', 'Groupextras'] },
  { name: 'Media', icon: '🎛️', cats: ['Media'] },
  { name: 'Tools', icon: '🧰', cats: ['Tools'] },
  { name: 'Privacy', icon: '🔐', cats: ['Viewonce', 'Privacy'] },
  { name: 'General', icon: '⚙️', cats: ['General'] },
  { name: 'Owner', icon: '👑', cats: ['Owner'] },
];

// Vortex menu style: spiral/orbit motif, dotted stat rows, two-column command
// grid inside rounded section cards. Deliberately its own look.
const RULE = '━━━━━━━━━━━━━━━━━━';
const CARD_END = '╰────────────────╯';
const cardTop = (icon, title) => `╭─⟡ ${icon} *${title}* ⟡─╮`;

function greeting(tz) {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: tz, hour: 'numeric', hour12: false })) % 24;
  if (hour < 5) return 'Burning the midnight oil';
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  if (hour < 22) return 'Good evening';
  return 'Good night';
}

/** Commands the current user may see, grouped into ordered sections. */
function buildSections(ctx) {
  // .xv is hidden by default; it only appears in the menu when XV_ENABLED
  // is on AND the viewer is owner/sudo, so customers/strangers never see it.
  const xvVisible = config.xvEnabled && (ctx.isOwner || ctx.isSudo);
  const visible = [...ctx.commands].filter(
    (c) => ((!c.hidden || (c.name === 'xv' && xvVisible)) && (!c.owner || ctx.isOwner))
  );
  const sections = SECTIONS.map((s) => ({ ...s, cmds: visible.filter((c) => s.cats.includes(c.cat)) }));
  // any plugin category we do not know about still gets a section
  const known = new Set(SECTIONS.flatMap((s) => s.cats));
  for (const cat of new Set(visible.map((c) => c.cat).filter((c) => !known.has(c)))) {
    sections.push({ name: cat, icon: '✨', cats: [cat], cmds: visible.filter((c) => c.cat === cat) });
  }
  return sections.filter((s) => s.cmds.length);
}

function header(ctx, total, speedMs) {
  const { botName, ownerName, prefix, timezone, aiName } = ctx.config;
  const mode = store.db.mode || ctx.config.mode;
  const who = ctx.msg.pushName || 'there';
  const date = new Date().toLocaleString('en-GB', { timeZone: timezone, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const time = new Date().toLocaleString('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hour12: false });
  const mem = Math.round(process.memoryUsage().rss / 1024 / 1024);
  const totalMem = Math.round(require('os').totalmem() / 1024 / 1024);
  const ramPct = totalMem ? Math.min(100, Math.round((mem / totalMem) * 100)) : 0;
  const filled = Math.round(ramPct / 10);
  const ramBar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  let version = '3.2.3';
  try { version = require('../package.json').version || version; } catch { /* keep default */ }
  const host = process.env.RAILWAY_ENVIRONMENT ? 'Railway' : process.env.SPACEIFY ? 'Spaceify' : 'Panel';
  const spaced = botName.length <= 10 ? botName.toUpperCase().split('').join(' ') : botName.toUpperCase();
  const row = (icon, label, value) => `${icon} ${label} ┄ ${value}`;

  return [
    '      ✦ · ✦ · ✦',
    `   🌀 *${spaced}* ⚡`,
    `  _${aiName} lives here_ 💜`,
    '      ✦ · ✦ · ✦',
    RULE,
    row('👋', 'User', who),
    row('👑', 'Owner', ownerName),
    row('⌨️', 'Prefix', `[ ${prefix} ]`),
    row('🖥️', 'Host', host),
    row('🧩', 'Plugins', total),
    row('🌐', 'Mode', mode),
    row('🔖', 'Version', version),
    row('⚡', 'Speed', `${(speedMs / 1000).toFixed(2)}s`),
    row('⏱️', 'Uptime', uptime()),
    row('💾', 'Usage', `${mem} MB of ${totalMem >= 1024 ? `${(totalMem / 1024).toFixed(1)} GB` : `${totalMem} MB`}`),
    row('🧠', 'RAM', `${ramBar} ${ramPct}%`),
    row('📅', 'Date', `${date} · ${time}`),
    RULE,
    `👋 _${greeting(timezone)}, ${who}!_`,
  ].join('\n');
}

function footer(ctx) {
  const p = ctx.config.prefix;
  return [
    cardTop('💡', 'TIPS'),
    `➤ ${p}menu music — one category`,
    `➤ ${p}menu play — one command`,
    `➤ start with *${ctx.config.aiName}* to talk to the AI`,
    CARD_END,
    `🌀 _${ctx.config.botName} · spun up by ${ctx.config.ownerName}_`,
  ].join('\n');
}

function mainList(ctx, sections) {
  const p = ctx.config.prefix;
  return sections
    .map((s) => {
      const cells = s.cmds.map((c) => `✦ ${p}${c.name}`);
      const rows = [];
      for (let i = 0; i < cells.length; i += 2) {
        rows.push(cells[i + 1] ? cells[i].padEnd(19) + cells[i + 1] : cells[i]);
      }
      return [cardTop(s.icon, s.name.toUpperCase()), ...rows, CARD_END].join('\n');
    })
    .join('\n\n');
}

function sectionDetail(ctx, s) {
  const p = ctx.config.prefix;
  const rows = s.cmds.flatMap((c) => {
    const alias = (c.aliases || []).length ? ` _(${c.aliases.slice(0, 3).map((a) => p + a).join(', ')})_` : '';
    return [`✦ *${p}${c.name}*${alias}`, `   ${c.desc}`, ''];
  });
  rows.pop(); // no trailing empty line
  return [cardTop(s.icon, s.name.toUpperCase()), ...rows, CARD_END].join('\n');
}

function commandDetail(ctx, c) {
  const p = ctx.config.prefix;
  const rows = [`📝 ${c.desc}`];
  if ((c.aliases || []).length) rows.push(`🔁 Also ┄ ${c.aliases.map((a) => p + a).join('  ')}`);
  if (c.owner) rows.push('👑 Owner only');
  return [cardTop('◉', `${p}${c.name}`), ...rows, CARD_END].join('\n');
}

module.exports = {
  _buildSections: buildSections,
  commands: [
    {
      name: 'menu',
      aliases: ['help', 'cmds', 'start'],
      desc: 'Show this menu. Use .menu <category> or .menu <command> for details',
      async run(ctx) {
        const t0 = Date.now();
        const sections = buildSections(ctx);
        const total = sections.reduce((n, s) => n + s.cmds.length, 0);
        const arg = ctx.text.trim().toLowerCase().replace(ctx.config.prefix, '');

        // .menu <category> or .menu <command>
        if (arg) {
          const section = sections.find((s) => s.name.toLowerCase() === arg || s.name.toLowerCase().startsWith(arg));
          if (section) return ctx.reply(`${sectionDetail(ctx, section)}\n\n${footer(ctx)}`);

          const cmd = ctx.getCommand(arg);
          const xvVisible = config.xvEnabled && (ctx.isOwner || ctx.isSudo);
          if (cmd && (!cmd.hidden || (cmd.name === 'xv' && xvVisible)) && (!cmd.owner || ctx.isOwner)) return ctx.reply(commandDetail(ctx, cmd));

          const names = sections.map((s) => s.name.toLowerCase()).join(', ');
          return ctx.reply(`❌ No category or command called *${arg}*.\nCategories: ${names}`);
        }

        const head = header(ctx, total, Date.now() - t0);
        const list = `${mainList(ctx, sections)}\n\n${footer(ctx)}`;

        // Image captions are limited (~1000 chars), so with a menu image: image + header, then the list.
        // Prefer the owner's custom image (.setmenu), else the bundled Vortex logo.
        const menuImageFile = (store.db.menuImage && fs.existsSync(store.menuPath))
          ? store.menuPath
          : (fs.existsSync(BUNDLED_LOGO) ? BUNDLED_LOGO : null);
        if (menuImageFile) {
          await ctx.sock.sendMessage(
            ctx.jid,
            { image: fs.readFileSync(menuImageFile), caption: head },
            { quoted: ctx.msg }
          );
          return ctx.sock.sendMessage(ctx.jid, { text: list });
        }
        // Plain text: the 4001-char invisible run that used to fold the menu
        // behind "Read more" made the phone choke on it ("Waiting for this message").
        await ctx.reply(`${head}\n${list}`);
      },
    },
    {
      name: 'ping',
      desc: 'Check the bot is alive',
      async run(ctx) {
        const t = Date.now();
        const sent = await ctx.sock.sendMessage(ctx.jid, { text: 'Pong' }, { quoted: ctx.msg });
        await ctx.sock.sendMessage(ctx.jid, { text: `🏓 Pong: ${Date.now() - t}ms`, edit: sent.key });
      },
    },
  ],
};
