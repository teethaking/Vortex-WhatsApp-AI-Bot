/**
 * .image — generate an AI image from a text prompt.
 * Free via Pollinations.ai (no API key needed): the prompt is sent as a URL and the
 * service returns the generated image. Usage: .image a giraffe in viking armor
 */

// Per-chat cooldown so one chat cannot spam generations.
const COOLDOWN_MS = 20_000;
const lastUsed = new Map(); // chatJid -> timestamp ms

async function generate(prompt) {
  const seed = Math.floor(Math.random() * 1_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&seed=${seed}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(`image service returned ${res.status}`);
  const type = (res.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('image/')) throw new Error('image service did not return an image');
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('image service returned an empty file');
  return buf;
}

module.exports = {
  commands: [
    {
      name: 'image',
      aliases: ['img', 'genimg'],
      public: true,
      cat: 'Fun',
      desc: 'Generate an AI image from a prompt: .image a cat in space',
      async run(ctx) {
        const prompt = (ctx.text || '').trim();
        if (!prompt) return ctx.reply(`Give me a prompt. Example: ${ctx.config.prefix}image a giraffe in viking armor`);
        const now = Date.now();
        const last = lastUsed.get(ctx.jid) || 0;
        if (now - last < COOLDOWN_MS) {
          return ctx.reply(`Hold on a sec — try again in ${Math.ceil((COOLDOWN_MS - (now - last)) / 1000)}s.`);
        }
        lastUsed.set(ctx.jid, now);
        try {
          const buf = await generate(prompt);
          await ctx.sock.sendMessage(ctx.jid, { image: buf, caption: prompt });
        } catch (e) {
          console.error('[image]', e.message);
          await ctx.reply(`Could not generate that image: ${e.message.split('\n')[0]}`);
        }
      },
    },
  ],
};
