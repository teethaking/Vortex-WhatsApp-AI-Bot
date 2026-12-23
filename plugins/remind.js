const store = require('../lib/store');
const scheduler = require('../lib/scheduler');
const { parseDuration, formatDuration } = require('../lib/time');

module.exports = {
  commands: [
    {
      name: 'remind',
      aliases: ['reminder'],
      cat: 'Tools',
      desc: 'Remind you in this chat: .remind 10m call Dad (s/m/h/d, max 7 days)',
      async run(ctx) {
        const ms = parseDuration(ctx.args[0]);
        const text = ctx.args.slice(1).join(' ').trim();
        if (!ms || !text) {
          return ctx.reply(`Usage: ${ctx.config.prefix}remind <time> <what to remind you about>\nExample: ${ctx.config.prefix}remind 10m call Dad\nTimes: 30s, 10m, 2h, 1d (max 7 days)`);
        }
        scheduler.add('remind', ctx.jid, ms, { user: ctx.sender, text });
        await ctx.reply(`⏰ I'll remind you in ${formatDuration(ms)}: ${text}`);
      },
    },
    {
      name: 'reminders',
      cat: 'Tools',
      desc: 'List your pending reminders in this chat',
      async run(ctx) {
        const now = Date.now();
        const mine = store.db.timers.filter((t) => t.type === 'remind' && t.group === ctx.jid && (t.user === ctx.sender || ctx.isOwner));
        if (!mine.length) return ctx.reply('No pending reminders in this chat.');
        const lines = mine
          .sort((a, b) => a.at - b.at)
          .map((t, i) => `${i + 1}. in ${formatDuration(Math.max(0, t.at - now))} — ${t.text}`);
        await ctx.reply(`*Pending reminders*\n${lines.join('\n')}`);
      },
    },
  ],
};
