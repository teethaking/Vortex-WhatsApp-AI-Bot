require('dotenv').config();

const digits = (s) => (s || '').replace(/\D/g, '');

const botName = process.env.BOT_NAME || 'Vortex';
const ownerName = process.env.OWNER_NAME || 'Tobe';

const aiProvider = (process.env.AI_PROVIDER || 'anthropic').toLowerCase() === 'openai' ? 'openai' : 'anthropic';

module.exports = {
  botName,
  ownerName,
  prefix: process.env.PREFIX || '.',
  ownerNumber: digits(process.env.OWNER_NUMBER),
  // private: only the owner and sudo users can use the bot. public: everyone.
  mode: (process.env.MODE || 'private').toLowerCase() === 'public' ? 'public' : 'private',
  usePairingCode: process.env.USE_PAIRING_CODE === 'true',
  stickerPack: process.env.STICKER_PACK || botName,
  stickerAuthor: process.env.STICKER_AUTHOR || ownerName,
  autoSaveViewOnce: process.env.AUTO_SAVE_VIEWONCE === 'true',
  maxMb: Number(process.env.MAX_MB) || 60,
  // .xv (XVideos search/download): ON by default (XV_ENABLED unset = true),
  // plus a persisted in-chat .xv on|off switch (store.db.xvOn).
  // XV_ENABLED=false (or 0/no/off) is a hard-off over the switch.
  // Owner/sudo, private chats only. XV_MAX_MB caps the sent file (100).
  xvEnabled: !/^(false|0|no|off)$/i.test((process.env.XV_ENABLED || '').trim()),
  xvMaxMb: Number(process.env.XV_MAX_MB) || 100,
  xvTimeoutMs: Number(process.env.XV_TIMEOUT_MS) || 600_000,
  maxSongMinutes: Number(process.env.MAX_SONG_MINUTES) || 20,
  ttsLang: process.env.TTS_LANG || 'en',
  timezone: process.env.TIMEZONE || 'Africa/Lagos',
  warnLimit: Math.max(1, Number(process.env.WARN_LIMIT) || 3),
  startupMessage: process.env.STARTUP_MESSAGE !== 'false',
  // DM the owner when a new commit is pushed to the bot's GitHub repo
  updateNotify: process.env.UPDATE_NOTIFY !== 'false',
  updateRepo: process.env.UPDATE_REPO || 'teethaking/Vortex-WhatsApp-AI-Bot',
  updateBranch: process.env.UPDATE_BRANCH || 'main',
  // Auto-follow this WhatsApp channel once when the bot connects.
  // CHANNEL_FOLLOW_URL overrides it; set to off/false to disable.
  channelFollowUrl: /^(off|false|no|0)$/i.test(process.env.CHANNEL_FOLLOW_URL || '')
    ? ''
    : process.env.CHANNEL_FOLLOW_URL || 'https://whatsapp.com/channel/0029VbE1Jk7G3R3lO0z5HA2x',

  // AI assistant
  aiName: process.env.AI_NAME || 'Riri',
  aiProvider, // "anthropic" or "openai" (any OpenAI-compatible API: OpenAI, Groq, OpenRouter, Gemini...)
  aiKey: process.env.AI_API_KEY || '',
  aiModel: process.env.AI_MODEL || (aiProvider === 'openai' ? 'gpt-4o-mini' : 'claude-haiku-4-5-20251001'),
  aiBaseUrl: (process.env.AI_BASE_URL || (aiProvider === 'openai' ? 'https://api.openai.com/v1' : 'https://api.anthropic.com')).replace(/\/+$/, ''),
};
