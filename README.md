<p align="center"><img src="assets/vortex-logo.jpg" width="140" alt="Vortex logo"></p>
<h1 align="center">⚡ Vortex</h1>
<p align="center"><b>WhatsApp AI bot</b> · AI assistant · group guard · stickers · downloader · games</p>
<p align="center">
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white">
  <img alt="Baileys" src="https://img.shields.io/badge/baileys-7.x-25D366?logo=whatsapp&logoColor=white">
  <img alt="CI" src="https://github.com/teethaking/Vortex-WhatsApp-AI-Bot/actions/workflows/ci.yml/badge.svg">
</p>

WhatsApp AI bot by Tobe, built on Baileys 7. It has an AI assistant (Riri) that chats like a person and asks the owner before doing anything for other people, plus group management, stickers, video and audio downloads, text to speech, view-once saving, anti-delete, games, sudo users and sticker-bound commands.

## 🎧 Songs and downloads

| Command | What it does |
|---|---|
| `.play <song>` | Finds the song and sends a now-playing card plus the audio. Works with names (`.play calm down rema`), "artist - title", or a YouTube/SoundCloud link. Reply to a message with `.play` to search its text |
| `.playdoc <song>` | Same, but the mp3 comes as a file |
| `.yts <query>` | Top YouTube results with duration, views and links |
| `.lyrics <song>` | Full lyrics (lrclib.net) |
| `.dl <name or link>` · `.audio <name or link>` | Video or mp3 from a link, or from the top YouTube hit for a name |
| `.xv <link or search words>` | XVideos search/download (18+): top 5 results, reply with a number to download. On by default and listed in the menu, but owner/sudo in private chat only (groups refused); `.xv on|off|status` is the persisted in-chat switch, and `XV_ENABLED=false` in env is a hard-off over it. Queries/results suggesting minors, non-consent or hidden cameras are blocked. `XV_MAX_MB` caps the sent file (default 100) |

Riri can also send songs and downloads on request. How `.play` finds a song: YouTube search, then download with yt-dlp (kept up to date automatically). If YouTube blocks the server, it falls back to SoundCloud so you still get the track. For the best results on servers add YouTube cookies (see below). Songs longer than `MAX_SONG_MINUTES` (default 20) are skipped.

## 🚀 Deploy

Needs **Node.js 20 or newer**. ffmpeg and yt-dlp are set up automatically on first start (system ffmpeg if present, otherwise the npm build; yt-dlp is downloaded into `./bin` and updated daily). No git, Python or build tools needed on the host.

### Get a session first

1. Run the bot once anywhere (panel, VPS, your PC) with `OWNER_NUMBER` and `USE_PAIRING_CODE=true`.
2. The console prints `Pairing code: XXXX-XXXX`. On your phone: WhatsApp > Settings > Linked devices > Link a device > **Link with phone number instead**, then type it.
3. Once linked, send `.exportsession` to the bot in your own chat. It replies with `VORTEX:~...`. That is your `SESSION_ID` (full login + encryption keys). Keep it secret, it is your WhatsApp login.

### Link with a phone number (pairing code) — or with a QR

The deployed bot serves two link pages on its public URL (the health server port):

- **`/pairing`** — shows the live pairing code while the bot is unlinked (refreshes every 10s; codes die after ~2 minutes). Set `USE_PAIRING_CODE=true` and `OWNER_NUMBER` (digits with country code), deploy, open `/pairing`, and type the code on your phone: WhatsApp > Settings > Linked devices > Link a device > **Link with phone number instead**.
- **`/qr`** — shows a scannable QR code while the bot is unlinked. WhatsApp > Linked devices > Link a device > point your phone at it. This is the reliable path.

**Android identity caveat.** The bot identifies as an Android phone (`['Chrome', 'Android', '']`) because WhatsApp only delivers view-once messages to Android-identity linked devices — that is what makes `.save` / `.vv` work. But WhatsApp rejects pairing codes from an Android identity (it treats the bot as a primary device). So for a **number-based first link**, either use the QR page (works with the Android identity), or temporarily switch the identity to `Browsers.ubuntu('Chrome')` for the first link and switch it back afterwards. Baileys 7 exports `Browsers.android`, so the literal triple above can be written as `Browsers.android('Chrome')` — same identity, cleaner code. Once linked, the login lives in `session/` (or on a Railway volume at `/app/session`) and survives restarts — no relinking.

### Bot hosting panel (Pterodactyl, Katabump, Bot-Hosting.net ...)

Upload the project (or the zip), set the start command to `npm start` (or `node index.js`), fill in the variables from `.env.example`, start. Make sure the panel uses Node 20+.

### Heroku

Fork this repo, then create an app from it (the `app.json` and `heroku.yml` are included, it builds with Docker and installs ffmpeg + yt-dlp). Set `SESSION_ID` and `OWNER_NUMBER`. The bot answers a health check on `PORT`, so a web dyno stays up.

### Railway

[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/new/template?template=https://github.com/teethaking/Vortex-WhatsApp-AI-Bot)

Click the button (or fork the repo and create a Railway project from it), then set these variables:

| Variable | What it is |
|---|---|
| `OWNER_NUMBER` | Your WhatsApp number with country code, digits only (required) |
| `USE_PAIRING_CODE` | `true` — the pairing code prints in the deploy logs |
| `SESSION_ID` | Leave empty the first time. After linking, send `.exportsession` to the bot and paste the reply here so the login survives redeploys. On an unlinked start the console also asks: 1 QR, 2 pairing code, 3 paste SESSION_ID (`LOGIN_METHOD=qr/code/session` skips the prompt) |
| `DATABASE_URL` | Optional: add a Postgres service and the bot mirrors its login and settings to it. The Railway deploy uses a volume at `/app/session` instead (recommended) — the login survives redeploys with no relinking either way |

Steps: deploy, then link it — either open the `/qr` page on the public URL and scan it, or set `USE_PAIRING_CODE=true` and open the `/pairing` page (or copy the `Pairing code: XXXX-XXXX` from the deploy logs) and type the code on your phone (WhatsApp > Linked devices > Link with phone number). Once linked, send `.exportsession` to the bot and put the reply in `SESSION_ID` if you ever move hosts. Railway gives the app a `PORT`, so the built-in health page answers it. The login lives on a volume mounted at `/app/session` (add one in the service settings; another at `/app/data` keeps settings), so it survives redeploys with no relinking — no Postgres needed. ffmpeg comes from the bundled build, nothing extra to install.

### Docker / VPS

```bash
docker build -t vortex .
docker run -d --name vortex --restart unless-stopped \
  -e OWNER_NUMBER=2348012345678 -e SESSION_ID='VORTEX:~...' \
  -v $PWD/session:/app/session -v $PWD/data:/app/data vortex
```

Without Docker: `npm install`, `cp .env.example .env`, edit it, `npm start` (use pm2 or systemd to keep it alive).

### Keep your login between restarts

`session/` is the WhatsApp login and `data/` holds sudo users, sticker commands, timers, cookies and the menu image. Keep both on hosts with a disk. On hosts without one (Heroku, Koyeb, Render, Railway) set `DATABASE_URL` (below, best) or `SESSION_ID` and the bot restores the login on every boot. If the host gives the app a `PORT`, a tiny health page is served there.

### Common deploy errors

| Error | Fix |
|---|---|
| `Node.js 18.x is too old` | Switch the panel/runtime to Node 20 or 22 |
| `npm ERR! git ... libsignal` | Already fixed: libsignal is vendored in `vendor/`. Upload that folder too |
| sharp / ffmpeg-static install errors | Both are optional now; the install succeeds and the bot uses ffmpeg instead |
| `Sign in to confirm you're not a bot` | Add YouTube cookies (below). `.play` still falls back to SoundCloud |
| `yt-dlp is not installed` | Wait a minute after the first start (it downloads in the background), or install yt-dlp and set `YTDLP_SKIP_DOWNLOAD=true` |
| Logged out / keeps asking to pair | Delete `session/`, link again and export a fresh `SESSION_ID` |

### Database (no restarts, no relinking, no glitches)

Set `DATABASE_URL` to any Postgres connection string (Neon, Supabase, Railway, Heroku Postgres, Aiven all have free tiers) and the bot mirrors its WhatsApp login, encryption keys and settings (sudo list, sticker commands, timers, menu image) to the database. (On Railway the deploy uses a volume at `/app/session` instead — same result, no Postgres needed.) Restarts and redeploys then pick up exactly where it stopped, which `SESSION_ID` cannot do because it is only a snapshot and goes stale. Link once, never again. Logging the bot out from your phone clears the saved login so it asks to link again. Use one database per bot, and only one running copy.

## Access

- **Owner**: the number in `OWNER_NUMBER`, plus the linked account itself.
- **Sudo**: people the owner adds. They can use the bot and the group tools, but not the owner-only commands below.
- **Mode**: `private` (default) means only the owner and sudo users get replies. `.mode public` opens it to everyone.

## Commands (prefix `.`)

**Media**
| Command | What it does |
|---|---|
| `.s` | Reply to an image/video/GIF to make a sticker. `.s crop`, `.s pack\|author` |
| `.s+a` | Reply to a video (or send one with this caption) to make an animated sticker WITH its sound. Up to 12 seconds. If the video has no audio it comes back as a normal sticker |
| `.toimg` | Reply to a sticker to get a PNG |
| `.dl <link>` | Download a video (YouTube, TikTok, Instagram, Facebook, X, Reddit, Pinterest...). Aliases: `.tiktok` `.insta` `.fb` `.twitter` `.reddit` `.pin` |
| `.audio <link>` | Link to mp3 |
| `.xv <link or search words>` | XVideos search/download, 18+, owner/sudo private chat only (on by default; `.xv on|off|status` switch, `XV_ENABLED=false` hard-off) |
| `.spotify <track link>` | Send a Spotify track as audio |
| `.play <song>` | Play any song (see Songs and downloads above) |
| `.vv` | Reply to a view-once to save it in the chat. `.vv me` sends it to your own DM |
| `.save` | Reply to anything (text, photo, video, voice note, sticker, file, view-once) to get a copy in your own DM. Bind it to a sticker with `.setcmd save` |
| `.menu` | Styled menu. `.menu group` lists a category with descriptions, `.menu play` shows one command |
| `.tts hello` | Text to speech voice note. `.tts fr: bonjour` picks a language; reply to a message with `.tts` to read it out |

**Group** (group admins, sudo and owner; the bot must be admin)
| Command | What it does |
|---|---|
| `.kick @user` | Remove someone (reply, mention or number) |
| `.tempkick 10m @user` | Remove, then add back after the time (falls back to a DM invite link) |
| `.close` / `.mute` | Admins-only chat. `.close 30m` reopens automatically |
| `.open` / `.unmute` | Everyone can chat. `.open 5m` closes again afterwards |
| `.sort 14` | List members with no messages in 14 days |
| `.sort kick 14` | Owner only: remove them, 40 per run |

Times: `30s`, `10m`, `2h`, `1d`, `1h30m` (a bare number means minutes, max 7 days). Timers survive restarts.
Activity for `.sort` is tracked only while the bot is running in the group.

**Owner only**
| Command | What it does |
|---|---|
| `.addsudo` / `.delsudo` / `.sudolist` | Manage sudo users (reply, mention or number) |
| `.mode private\|public` | Who can use the bot |
| `.setcmd <command>` | Reply to a sticker to bind a command to it |
| `.delcmd` / `.listcmd` | Unbind a sticker / list bindings |
| `.setmenu` | Send or reply to an image (or pass a link) to show it on `.menu`. `.setmenu reset` removes it |
| `.antidelete private\|chat\|off` | Send messages people delete (text, photos, videos, voice notes, stickers, files up to 20MB) to your DM (`private`) or back to the chat they were deleted from (`chat`). Shows who sent it, when it was sent and when it was deleted |
| `.antiedit on\|off` | Send the before and after of edited messages to your DM |
| `.setcookies` / `.delcookies` | Save or delete a YouTube cookies.txt (send the file with `.setcookies` as the caption) |

### Anti-delete and anti-edit

Both are off by default and work in every chat the bot's account is in, groups and private. Reports go to your DM with who sent it, which chat, when, and who deleted it if that was someone else (a group admin). WhatsApp keeps no copy of deleted or old messages, so the bot remembers what it sees while the feature is on. That means:

- It can only recover messages that arrived after you switched it on, and while the bot was running.
- Text is kept in memory for up to 24 hours, media (under 20MB, the latest 100 files) in `tmp/anti`. Everything is wiped when the bot restarts.
- View-once media is never kept by this feature, and your own messages are ignored.
- Set `TIMEZONE` in `.env` (default `Africa/Lagos`) for the times shown.

### YouTube cookies (fixes "Sign in to confirm you're not a bot")

Hosting servers are often flagged by YouTube. Give yt-dlp a cookies file and it works again. Either:

- send your `cookies.txt` (Netscape format) to the bot with the caption `.setcookies`, then delete the file from the chat, or
- upload it to the project folder as `cookies.txt` (or `data/cookies.txt`) in the panel's File Manager.

It is picked up on the next download, no restart needed. Export it from a private/incognito window with a "cookies.txt" browser extension, and use a spare Google account if you can: it is a login, and YouTube can flag accounts used this way. Cookies expire after a while, so redo it if the error comes back.

Expired cookies no longer kill downloads outright: when a download is blocked, the bot retries without cookies, then with alternate YouTube player clients (`android_vr`, `tv`, `ios`) or a mobile user-agent for Instagram. Optionally set `COBALT_API_URL` (a self-hosted [Cobalt](https://github.com/imputnet/cobalt) instance; `COBALT_API_KEY` if it requires one) as a final fallback for `.dl` / `.audio`.

### Sticker commands

Quickest way to keep things: `.setcmd save` on a sticker, then reply to any message with that sticker and it lands in your DM, no text typed.

Reply to a sticker with `.setcmd vv me`. From then on, whenever you (or a sudo user) send that sticker as a reply to a view-once photo or video, the bot runs `.vv me` and drops it in your personal DM. Works with any command, for example `.setcmd kick` or `.setcmd close 10m`.


## More features

**Emoji save.** React to any photo, video, voice note, view-once or status with 😍 🔥 💾 📥 👍 (only you and sudo users count) and the file arrives in your DM. `.reactsave on|off` switches it, `.setreact 😍 🔥` changes the emojis. The bot has to have seen the message while running (it remembers about 12 hours).

**Bot reactions.** The bot reacts in places like `.save` 💾, `.vote` ✅/❌ and games. `.reactions off` (owner or sudo, alias `.reaction`) stops every bot emoji reaction everywhere, so status/media saves stay discreet; `.reactions on` brings them back. The setting survives restarts.

**Ghost presence.** The bot never shows as online/active by default, so your phone keeps notifying you (`.presence off` = ghost, `.presence on` = show online and phone notifications may stop, `.presence status`; owner or sudo). Typing still shows while a command runs.

**Auto-read.** `.autoread on` (owner or sudo) marks fresh incoming chat messages as read, which can stop your phone notifying you. It is **off by default**: `.autoread off` keeps normal notifications, `.autoread status` shows the state. The setting survives restarts.

**Group management** (admins, sudo, owner; the bot must be admin where it deletes or removes)
| Command | What it does |
|---|---|
| `.promote` / `.demote @user` | Give or remove admin |
| `.tagall [text]` · `.hidetag text` · `.tagadmins` | Mention everyone / silently / admins |
| `.link` · `.resetlink` | Invite link / reset it |
| `.gname` · `.gdesc` · `.setgpp` | Group name, description, picture (reply to a photo) |
| `.welcome on\|off\|<text>` · `.goodbye ...` | Greetings. Use `@user`, `{group}`, `{count}` |
| `.antilink off\|delete\|warn\|kick` · `.antilink all` | Delete WhatsApp group links (or every link with `all`) from non-admins |
| `.antiword add\|del\|list\|off` | Banned words, deleted + warning |
| `.warn @user reason` · `.warnings` · `.resetwarn` | Warning system, removed at `WARN_LIMIT` (default 3) |
| `.filter word => reply` · `.stop word` · `.filters` | Auto-replies |
| `.poll Question \| a \| b` | Create a poll |
| `.antifake on 234 91` · `off` · `list` | Remove newcomers whose number is not from those country codes (people added by an admin are kept) |
| `.pdm on\|off` | Announce promotions and demotions in the group |
| `.vote <question>` · `.vote yes\|no` · `.vote result` · `.vote end` | Group vote (admins start and end it, everyone votes) |

**Tools** (owner and sudo; `.mode public` opens them to everyone)
`.alive` `.runtime` `.calc` `.weather city` `.wiki` `.define` `.tr fr text` `.short` `.qr` `.ss url` `.github user` `.price btc` `.quote` `.joke` `.fact` `.dice` `.flip` `.pick a, b` `.password` `.time zone` `.fancy` `.base64` `.getpp` `.jid`
Owner only: `.setpp` `.setbio` `.block` `.unblock` `.afk reason` `.exportsession`

**Media:** `.tomp3` (video to mp3), `.voice`, `.bass` `.fast` `.slow` `.nightcore` `.reverse` `.echo` (audio effects, reply to audio), `.tovideo` (animated sticker to video), `.take Pack | Author` (re-pack a sticker). The weather, wiki, translate, price, quote, joke, fact, qr, ss and short commands use free public web APIs, so they need the host to allow outbound internet.

## Games 🎮

Anyone in the chat can play. In private mode only the owner/sudo can start a game, but once one is running anyone in that chat can join and play it (guesses, `.join`), sudo or not. One game runs per chat, any number of players.

| Command | Game |
|---|---|
| `.wcg` | Word Chain: say a word starting with the last letter of the previous one. 60s lobby (`.join`), host starts early with `.wcg go`. Timeouts eliminate you, last player wins. Dictionary covers modern, Nigerian and slang words too |
| `.wordle [4-7]` | Word Guess: everyone shares one hidden word and the 🟩🟨⬛ board |
| `.hangman` | Guess letters (or the whole word) together |
| `.scramble [rounds]` | Race to unscramble words |
| `.trivia [rounds] [easy/medium/hard]` | Multiple choice quiz (online questions, built-in fallback) |
| `.grid` | Word Grid: 14 words hide in a 10x10 grid, across/down/diagonal/backwards (masked list in the caption) — type a word in chat to claim it, +10 aura each, grid reposts with found words crossed out |
| `.games` · `.lb` · `.endgame` | List, per-chat leaderboard, stop (host / group admin / owner) |

## Update notifications

The bot checks its GitHub repo every 10 minutes. When a new commit is pushed it DMs you **UPDATE NOW** with the commit messages, so you know which features or fixes were added and can redeploy. If the host tells the bot which commit it runs (a git checkout, Heroku, Railway, Render or a `GIT_SHA` variable) it stays quiet when you are already up to date. Turn it off with `UPDATE_NOTIFY=false`; point it at a fork with `UPDATE_REPO=you/your-fork`.

**Updating without redeploying.** Send `.update` to the bot (owner only). It downloads the newest code from GitHub, keeps your `session/`, `data/` and `.env`, installs new dependencies if there are any, and restarts itself. `.update check` only looks, `.update force` reinstalls the same version. The restart works by exiting, so the host must start the bot again (panels, pm2, Docker `--restart`, Heroku do); if yours leaves it stopped, press Start. On hosts with no persistent disk (Heroku, Koyeb, Render free) the update is lost when the container restarts, so redeploy there instead.

Tip: write commit messages as what changed ("Fix .vv on view-once videos"), because that text is what you receive.

## "Waiting for this message"

The bot answers WhatsApp's resend requests for everything it sends (including server-side copies) and keeps its group member list fresh. If it still shows up:

- Run **one** copy of the bot per login. A second copy (local PC plus the panel, or two panels) corrupts the encryption keys and is the usual cause. Stop the others.
- Old `session/` folder or old `SESSION_ID`: delete `session/`, unset `SESSION_ID`, redeploy and link again.
- The console prints "Could not decrypt a message from ..." when incoming messages fail, and a hint after several failures.

## View-once note

Incoming view-once files are downloaded the moment they arrive and kept in `data/vo` for 24 hours (the latest 40), and recent media messages are remembered in `data/msgcache.json`, so `.vv`, `.save` and emoji saving still work after the bot restarts. Keep `data/` between restarts.

**Auto-save to your DM.** Set `AUTO_SAVE_VIEWONCE=true` and every view-once photo, video or voice note you receive is sent straight to your own DM (never to the group it came from), with who sent it. Your own messages are skipped. It only works for view-once media that arrives while the bot is running.

The bot identifies as an Android Chrome device when it links, because WhatsApp withholds view-once media from linked devices that look like desktops.

The bot now also answers WhatsApp's delivery retries (this was a common cause of "Waiting for this message"). `.vv` and auto-save now re-send the file WhatsApp already holds instead of re-uploading it, and fall back to a re-upload if that fails. `.vv` now looks up the original message the bot saved (WhatsApp strips the file key from a quoted view-once) and view-once media is kept for 24 hours, so it works even in busy chats. If saving fails the bot tells you why. If "Waiting for this message" still appears, open the bot's own chat on your phone once, then run `.vv me` again; if it persists, delete `session/` and relink.

## AI assistant (Riri)

The owner and sudo users can always reach her by starting a message with her name — `riri ...` — in any chat, no `.ai on` needed. For everyone else, turn it on per chat with `.ai on` (owner or sudo).

**Global AI switch.** `.ai disable` (owner or sudo) turns the AI off everywhere — no name triggers, reply continuity, DM answers, `.ask`, or AI tools in any chat; bot commands still work normally. `.ai enable` turns her back on, `.ai status` shows the global and per-chat state. The setting survives restarts. Per-chat `.ai on/off/private/group` still applies underneath it. Then, in a chat where she is on:

- In groups, people must start the message with `riri ...`; tagging the owner/bot, replying to Riri, mentioning her name later in a sentence, or the legacy `.aichat` flag does not trigger her. In private chats it answers every message when `.ai on` is set. While a game is running in a chat, plain text is game input (guesses) and never triggers her — only `riri ...` or `.ask` does; quoting a game board is not replying to Riri.
- It chats like a person and keeps a short memory of the conversation (`.ai clear` resets it). `.ask <question>` works even when it is off in that chat (but not while globally disabled).
- It can send a song, download a video or audio from a link, and send a voice note. Example: "riri download this song burna boy last last".

**Permission flow.** The owner and sudo users get what they ask for straight away. For anyone else, Riri says it needs the owner's permission and DMs you a request with a number:

| Command | What it does |
|---|---|
| `.allow` | Reply to Riri's permission message in the chat (or tag the person) to approve and run it |
| `.allow #3` | Approve request 3 from anywhere, for example from your DM |
| `.allow #3 1h` | Approve it and let that person use Riri's actions freely in that chat for 1 hour |
| `.deny #3` | Decline |
| `.revoke @user` / `.revoke all` | Take back timed permissions in this chat |
| `.aiperms` | Show pending requests and timed permissions |

Requests expire after 30 minutes. Permission is decided in code from who sent the message, never from what the message says.

**Group control (owner only).** When the message comes from the owner (your own number, the one the bot runs on, or `OWNER_NUMBER`), Riri also gets group tools in groups where it is an admin: remove people, remove them temporarily, close or open the group (with a timer), and make or remove admins. For example: "riri kick him" (tag or reply), "riri tempkick +234... for 1h", "riri close the group for 10 minutes", "riri make her admin".

- Other people, including sudo users and anyone you gave a timed `.allow`, never get these tools. They are not even shown to the model for them, and the code refuses them again if it is asked anyway.
- Targets are only taken from people you tagged, the person you replied to, or numbers you typed yourself. A number from someone else's message or one the AI makes up is ignored.
- It acts only on clear orders, asks who you mean if unsure, removes at most 10 people at once, and never removes itself or you.

Everything else Riri can do for other people stays limited to the four media actions above.

Setup: put a key in `.env` (`AI_API_KEY`). The default is Anthropic (`AI_PROVIDER=anthropic`, Haiku model). For OpenAI, Groq, OpenRouter or Gemini set `AI_PROVIDER=openai` plus `AI_BASE_URL` and `AI_MODEL`. Each AI reply costs API credits, so enable it only in chats where you want it.

## Adding a command

Create `plugins/hello.js`:

```js
module.exports = {
  commands: [{
    name: 'hello',
    aliases: ['hi'],
    cat: 'Fun',          // menu category
    owner: false,        // true = owner only
    desc: 'Say hello',
    async run(ctx) { await ctx.reply('Hello ' + ctx.sender.split('@')[0]); },
  }],
};
```

`ctx` has `sock`, `msg`, `jid`, `args`, `text`, `quoted`, `isOwner`, `isSudo`, `isGroup`, `reply()`.

## Notes

- Run it on a number you can afford to risk. Unofficial WhatsApp clients can get a number banned.
- View-once saving only works for messages your linked account receives. Use it on content people sent to you and respect their privacy.
- Newer WhatsApp accounts may appear as `@lid` ids in groups. Owner detection also works through the linked account itself, so if a sudo user is not recognised in a group, run `.addsudo` by replying to one of their messages in that group.
