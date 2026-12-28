// Knowledge-question routing for Riri (v3.2.1).
//
// Tee, 2026-12-28: "riri what are the specs for dell g5" got "Nothing found
// on Wikipedia." Riri must be like Gemini: factual/knowledge questions are
// answered by the AI model from its own knowledge, in her voice. The .wiki
// command is only for explicit ".wiki X" / "check wikipedia" requests.
//
// This module only decides (a) is this a factual question, (b) does it need
// current info (price/latest/today...) worth a quick web grounding snippet.
// Grounding is best-effort: Brave/DuckDuckGo html, short timeout, failures return
// '' and the model answers from knowledge while admitting uncertainty.

const FACTUAL_RE =
  /\b(what|who|when|where|why|how|which|explain|define|meaning of|specs?|specifications?|difference between|vs\.?|history of|tell me about|price of|how much|cost of|latest|current|today|news about)\b/i;
// Person-opinion jokes stay casual, not factual ("what do you think of X").
const OPINION_RE = /\b(what do you think|do you like|do you love|your favou?rite|rate (him|her|them|me))\b/i;
// Action requests are commands/tools, not knowledge questions.
const ACTION_RE =
  /\b(play|download|sticker|save|remind|kick|close|open|promote|demote|send|make|create|convert|translate|sing|say)\b/i;
const CURRENT_RE =
  /\b(latest|newest|current|currently|today|now|price|cost|how much|release date|when (is|was|did)|news|score|who is (the )?(president|governor|ceo|minister))\b/i;

function isFactualQuestion(prompt) {
  const t = String(prompt || '').trim();
  if (!t || OPINION_RE.test(t)) return false;
  if (!FACTUAL_RE.test(t)) return false;
  // "how do i make a sticker" is an action, "how does soroban work" is knowledge.
  if (ACTION_RE.test(t) && !/\b(specs?|explain|what is|who is|difference|history|price|how much)\b/i.test(t)) return false;
  return true;
}

function needsCurrent(prompt) {
  return CURRENT_RE.test(String(prompt || ''));
}

const stripTags = (s) =>
  s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function braveSnippets(query, fetchImpl) {
  const res = await fetchImpl(`https://search.brave.com/search?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return '';
  const html = await res.text();
  const snippets = [];
  for (const m of html.matchAll(/class="generic-snippet[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/g)) {
    const s = stripTags(m[1]);
    if (s.length > 40) snippets.push(s.slice(0, 300));
    if (snippets.length >= 4) break;
  }
  return snippets.join('\n- ');
}

async function ddgSnippets(query, fetchImpl) {
  const res = await fetchImpl(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': UA },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return '';
  const html = await res.text();
  const snippets = [];
  for (const m of html.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)) {
    const s = stripTags(m[1]);
    if (s.length > 30) snippets.push(s.slice(0, 300));
    if (snippets.length >= 4) break;
  }
  return snippets.join('\n- ');
}

/** Top web snippets for grounding (Brave, then DuckDuckGo). '' on failure. */
async function fetchGrounding(query, fetchImpl = fetch) {
  for (const fn of [braveSnippets, ddgSnippets]) {
    try {
      const out = await fn(query, fetchImpl);
      if (out) return out;
    } catch {
      /* try next source */
    }
  }
  return '';
}

module.exports = { isFactualQuestion, needsCurrent, fetchGrounding };
