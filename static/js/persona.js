// persona.js — the house voice finishing pass for Line One.
//
// Pure utility: no substrate, no DOM, no model, no token. You init() it with a
// config block (the `persona` object from scripted-fallback.json) and call
// apply() on a finished reply, right before it's rendered. It is the LAST thing
// that touches the surface string — tool replies, chat, cache hits, greetings,
// and scripted fallbacks all converge through it, so the whole bot speaks in
// one voice.
//
// Design contract (the "robust like a pre-ChatGPT bot" rules):
//   - NEVER throws. Any internal error returns the text unchanged. A finishing
//     pass that can break the chat is the opposite of robust.
//   - Surface-only. It is applied OUTSIDE the cache/flux layer, so the stored
//     substrate stays clean and the SFX regenerates fresh on every serve —
//     a cache hit never replays the identical beep forever.
//   - Reads the room. SFX is suppressed on data/tool answers, on bad news
//     (apologies, "I can't", errors), and when the visitor has taken the wheel
//     with a standing instruction. Charm has an off-switch the bot runs itself.
//   - Bounded & even. A rate gate (percent of eligible replies) plus a
//     no-back-to-back cooldown, so density is predictable — charm, not a tic.
//
// Public API:
//   init(cfg)              -> void     (stash the persona config block)
//   apply(text, opts)      -> string   (opts: { tool, suppressed })
//   reset()                -> void     (test hook: clear cooldown state)

import { pickVaried } from "./phrasing.js?v=v0.6.14";
import { make as makeLog } from "./log.js";
const log = makeLog("persona");

let cfg = null;
let firedLast = false; // cooldown: never flourish two replies in a row.

export function init(config) {
  cfg = config && typeof config === "object" ? config : null;
  firedLast = false;
  if (cfg) {
    log.boot("persona ready · rate=" + (cfg.rate != null ? cfg.rate : 0) + "%");
  } else {
    log.warn("persona init · no config — pass-through mode");
  }
}

export function reset() {
  firedLast = false;
}

// A reply that delivers bad news (an apology, a refusal, an error) must never
// arrive wearing a cheerful beep. Conservative pattern — only the clear cases.
const BAD_NEWS = /\b(sorry|apolog|can'?t|cannot|couldn'?t|unable|failed|error|went sideways|no idea|not sure|unavailable)\b/i;

function isBadNews(text) {
  return BAD_NEWS.test(text || "");
}

// Roll once against a 0–100 rate. Defensive: a missing/garbage rate is 0.
function rolls(rate) {
  const r = Number(rate);
  if (!Number.isFinite(r) || r <= 0) return false;
  return Math.random() * 100 < r;
}

// Light, rare lexical swaps — "yes" → "affirmative". Funnier when it's seldom,
// so it rides its own (low) rate, independent of the SFX pass.
function applyLexicon(text) {
  const lex = cfg.lexicon || {};
  const rate = cfg.lexicon_rate;
  if (!rate || !Object.keys(lex).length) return text;
  return text.replace(/\b([A-Za-z']+)\b/g, (word) => {
    const lower = word.toLowerCase();
    if (!(lower in lex) || !rolls(rate)) return word;
    const swap = lex[lower];
    return word[0] === word[0].toUpperCase()
      ? swap.charAt(0).toUpperCase() + swap.slice(1)
      : swap;
  });
}

// Add ONE flourish — a lead-in OR a trailing boop, never both (keeps it light).
function addFlourish(text) {
  const inter = cfg.interjections || [];
  const trail = cfg.trailing || [];
  // Prefer a lead-in; fall back to a trailing tail if that's all there is.
  if (inter.length && (!trail.length || Math.random() < 0.5)) {
    const i = pickVaried(inter, "persona_inter");
    return i ? i + " " + text : text;
  }
  if (trail.length) {
    const t = pickVaried(trail, "persona_trail");
    return t ? text + t : text;
  }
  return text;
}

export function apply(text, opts = {}) {
  try {
    if (!text || !cfg) return text;
    // Read the room: data answers, suppressed turns, and bad news stay plain.
    if (opts.tool || opts.suppressed) { firedLast = false; return text; }
    if (cfg.suppress_when_badnews !== false && isBadNews(text)) { firedLast = false; return text; }

    let out = applyLexicon(text);

    // Cooldown: if we flourished last turn, sit this one out so the density
    // stays even no matter how the dice fall.
    if (firedLast) { firedLast = false; return out; }

    if (rolls(cfg.rate)) {
      out = addFlourish(out);
      firedLast = true;
    } else {
      firedLast = false;
    }
    return out;
  } catch (e) {
    // The whole point: a broken voice pass must not break the chat.
    log.warn("persona.apply failed — returning text unchanged", e);
    return text;
  }
}

log.boot("persona module loaded");
