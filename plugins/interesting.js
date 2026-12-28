// Interesting extras (v3.2.0): dollar rate, OCR, naija news, football,
// data codes, video compress. Free no-key routes only; every failure is a
// clean one-liner, never a raw error dump.
const fs = require('fs');
const { findMedia, downloadMedia, run, tmpName, cleanup } = require('../lib/utils');

async function getText(url, ms = 15000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms), headers: { 'user-agent': 'Mozilla/5.0 VortexBot' } });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.text();
}
const getJSON = async (url, ms) => JSON.parse(await getText(url, ms));
const fmt = (n) => Number(n).toLocaleString('en-NG', { maximumFractionDigits: 2 });
const pick = (ctx) => findMedia(ctx.msg.message) || (ctx.quoted && findMedia(ctx.quoted.message));
const stripTags = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#8217;|&rsquo;/g, "'").replace(/&#8220;|&#8221;|&quot;/g, '"').trim();

module.exports = {
  commands: [
    {
      name: 'fxrate',
      aliases: ['dollar', 'naira', 'fx'],
      cat: 'Tools',
      public: true,
      desc: 'Dollar / pound / euro to naira rate: .dollar',
      async run(ctx) {
        try {
          const d = await getJSON('https://open.er-api.com/v6/latest/USD');
          const ngn = d.rates?.NGN;
          if (!ngn) throw new Error('no rate');
          const gbp = ngn / d.rates.GBP;
          const eur = ngn / d.rates.EUR;
          await ctx.reply(`💵 *Exchange rate* (official)\n🇺🇸 $1 = *₦${fmt(ngn)}*\n🇬🇧 £1 = *₦${fmt(gbp)}*\n🇪🇺 €1 = *₦${fmt(eur)}*\n\nConvert any amount: ${ctx.config.prefix}convert 100 usd ngn`);
        } catch {
          await ctx.reply('💵 Rate service is not answering right now, try again in a bit.');
        }
      },
    },
    {
      name: 'ocr',
      aliases: ['totext', 'readtext'],
      cat: 'Tools',
      public: true,
      desc: 'Extract text from an image: reply to a photo with .ocr',
      async run(ctx) {
        const m = pick(ctx);
        if (!m || m.type !== 'image') return ctx.reply('Reply to a photo with .ocr and I will extract the text.');
        try {
          const buf = await downloadMedia(m);
          if (buf.length > 1024 * 1024) return ctx.reply('That image is over 1MB, send a smaller/clearer one for OCR.');
          const body = new URLSearchParams({
            apikey: process.env.OCR_API_KEY || 'helloworld',
            base64Image: `data:image/jpeg;base64,${buf.toString('base64')}`,
            OCREngine: '1',
            scale: 'true',
          });
          const res = await fetch('https://api.ocr.space/parse/image', { method: 'POST', body, signal: AbortSignal.timeout(60000) });
          const d = await res.json().catch(() => null);
          const text = d?.ParsedResults?.[0]?.ParsedText?.trim();
          if (!text) return ctx.reply('No readable text found in that image. Try a clearer, straight photo.');
          await ctx.reply(`📝 *Extracted text*\n\n${text.slice(0, 3500)}`);
        } catch {
          await ctx.reply('OCR service did not answer, try again in a bit.');
        }
      },
    },
    {
      name: 'news',
      aliases: ['headlines', 'naijanews'],
      cat: 'Search',
      public: true,
      desc: 'Latest Nigeria headlines: .news',
      async run(ctx) {
        try {
          const xml = await getText('https://www.punchng.com/feed/');
          const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 7).map(([, it]) => {
            const title = stripTags((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '');
            const link = stripTags((it.match(/<link>([\s\S]*?)<\/link>/) || [])[1] || '');
            return title ? `• ${title}${link ? `\n  ${link}` : ''}` : null;
          }).filter(Boolean);
          if (!items.length) throw new Error('empty');
          await ctx.reply(`🗞️ *Nigeria headlines* (Punch)\n\n${items.join('\n\n')}`);
        } catch {
          await ctx.reply('News feed is not answering right now, try again in a bit.');
        }
      },
    },
    {
      name: 'football',
      aliases: ['livescore', 'scores'],
      cat: 'Sports',
      public: true,
      desc: "Today's football matches & scores: .football",
      async run(ctx) {
        try {
          const today = new Date().toISOString().slice(0, 10);
          const d = await getJSON(`https://www.thesportsdb.com/api/v1/json/123/eventsday.php?d=${today}&s=Soccer`);
          const ev = (d.events || []).filter((e) => /english premier|spanish la liga|italian serie a|german bundesliga|french ligue 1|uefa champions|uefa europa|nigerian|npfl/i.test(e.strLeague || ''));
          const rows = (ev.length ? ev : d.events || []).slice(0, 12);
          if (!rows.length) return ctx.reply('No matches found for today. Try .matches epl for upcoming fixtures.');
          const lines = rows.map((e) => {
            const hs = e.intHomeScore, as = e.intAwayScore;
            const score = hs !== null && hs !== undefined && hs !== '' ? ` ${hs}-${as} ` : ' vs ';
            const time = (e.strTimestamp || '').slice(11, 16);
            return `⚽ ${e.strHomeTeam}${score} ${e.strAwayTeam}${time ? ` · ${time}` : ''}\n   ${e.strLeague || ''}`;
          });
          await ctx.reply(`⚽ *Football today* (${today})\n\n${lines.join('\n')}\n\nTables: .standings epl · Fixtures: .matches epl`);
        } catch {
          await ctx.reply('Football service is not answering right now, try again in a bit.');
        }
      },
    },
    {
      name: 'data',
      aliases: ['dataplans', 'ussd'],
      cat: 'Tools',
      public: true,
      desc: 'Nigeria data/airtime USSD codes (all networks): .data',
      async run(ctx) {
        await ctx.reply(
          '📶 *Data & airtime codes* (MTN, Airtel, Glo, T2/9mobile — same codes)\n\n' +
          '• Buy data plans: *312#\n' +
          '• Check data balance: *323#\n' +
          '• Check airtime balance: *310#\n' +
          '• Recharge: *311*PIN#\n' +
          '• Borrow airtime/data: *303#\n' +
          '• Share airtime/data: *321#\n' +
          '• Stop subscriptions: *305#\n' +
          '• Customer care: 300\n\n' +
          'Dial *312# to see current plan prices on your line.'
        );
      },
    },
    {
      name: 'compress',
      aliases: ['shrink', 'smaller'],
      cat: 'Media',
      public: true,
      desc: 'Compress a video to a smaller size: reply to a video with .compress',
      async run(ctx) {
        const m = pick(ctx);
        if (!m || m.type !== 'video') return ctx.reply('Reply to a video with .compress and I will shrink it.');
        const input = tmpName('mp4');
        const output = tmpName('mp4');
        try {
          const buf = await downloadMedia(m);
          fs.writeFileSync(input, buf);
          await run('ffmpeg', ['-y', '-i', input, '-vf', "scale='min(854,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', output], { timeout: 3 * 60 * 1000 });
          const out = fs.readFileSync(output);
          const mb = (b) => (b / 1048576).toFixed(1);
          await ctx.sock.sendMessage(ctx.jid, { video: out, mimetype: 'video/mp4', caption: `🗜️ Compressed: ${mb(buf.length)}MB → ${mb(out.length)}MB` }, { quoted: ctx.msg });
        } catch {
          await ctx.reply('Could not compress that video, it may be too large or damaged.');
        } finally {
          cleanup(input, output);
        }
      },
    },
  ],
};
