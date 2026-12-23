/**
 * .image — generate an AI image from a text prompt.
 * Free via Pollinations.ai (no API key needed): the prompt is sent as a URL and the
 * service returns the generated image. Usage: .image a giraffe in viking armor
 */

// Per-chat cooldown so one chat cannot spam generations.
// Pollinations free tier: ~1 image / 45s per network IP, so cooldown is GLOBAL, not per chat.
const COOLDOWN_MS = 50_000;
let lastUsedAt = 0;

async function generate(prompt) {
  const seed = Math.floor(Math.random() * 1_000_000);
  const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt)}?width=768&height=768&nologo=true&seed=${seed}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(90_000) });
  if (!res.ok) throw new Error(res.status === 402 || res.status === 429 ? 'image service rate limit — wait ~1 minute and try again' : `image service returned ${res.status}`);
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
        if (now - lastUsedAt < COOLDOWN_MS) {
          return ctx.reply(`Hold on a sec — image service limit, try again in ${Math.ceil((COOLDOWN_MS - (now - lastUsedAt)) / 1000)}s.`);
        }
        lastUsedAt = now;
        try {
          const buf = await generate(prompt);
          await ctx.sock.sendMessage(ctx.jid, { image: buf, caption: prompt.slice(0, 900) });
        } catch (e) {
          console.error('[image]', e.message);
          await ctx.reply(`Could not generate that image: ${e.message.split('\n')[0]}`);
        }
      },
    },
  ],
};
