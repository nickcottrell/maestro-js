// reflex.js — the deterministic input layer (the AIML / SmarterChild brain).
//
// Pure utility: no substrate, no DOM, no model. You init() it with a config
// block (the `persona` object from scripted-fallback.json) and call match() on
// raw user text BEFORE the model ever runs. It covers the predictable long tail
// a good pre-ChatGPT bot hand-authored: the pokes people type AT a bot to test
// it ("are you a robot?", "tell me a joke") and the awkward edge cases
// (gibberish, repeats, hostility). Each returns a varied, in-character canned
// reply — so those land every time and never burn inference.
//
// Separation of concerns: reflex understands INPUT (what did they type, is it
// one of the known shapes); persona styles OUTPUT (the house voice). The two
// never overlap.
//
// SAFETY: match() returns null for anything GROUNDED (a real substrate command
// like "what's hot"). The caller passes { grounded } so a poke regex can never
// swallow a live-data query. When grounded, reflex stays out of the way.
//
// Public API:
//   init(cfg)                       -> void
//   match(text, { lastText, grounded }) -> string | null
//   deflect()                       -> string   (in-character terminal fallback)

import { pickVaried } from "./phrasing.js?v=v0.6.14";
import { make as makeLog } from "./log.js";
const log = makeLog("reflex");

let cfg = null;
let pokes = []; // [{ re: RegExp, replies: [...] }]

export function init(config) {
  cfg = config && typeof config === "object" ? config : null;
  pokes = [];
  const list = (cfg && Array.isArray(cfg.pokes)) ? cfg.pokes : [];
  for (const p of list) {
    if (!p || !p.match || !Array.isArray(p.replies) || !p.replies.length) continue;
    try {
      pokes.push({ re: new RegExp(p.match, "i"), replies: p.replies });
    } catch (e) {
      log.warn("reflex · bad poke pattern skipped · " + p.match);
    }
  }
  log.boot("reflex ready · " + pokes.length + " pokes loaded");
}

const norm = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

// No alphanumerics at all (pure punctuation/symbols), or a single junk run with
// no vowels — the "that didn't parse" cases. Kept deliberately narrow.
function isGibberish(text) {
  const t = String(text || "").trim();
  if (!t) return false;
  if (!/[a-z0-9]/i.test(t)) return true; // pure punctuation / emoji
  if (t.length >= 4 && !/\s/.test(t) && !/[aeiou]/i.test(t) && /^[a-z]+$/i.test(t)) return true;
  return false;
}

const PROFANITY = /\b(fuck|shit|bitch|asshole|cunt|dick|bastard|piss off|screw you|stupid bot|dumb bot|you suck)\b/i;

function pick(bank, key) {
  const r = (cfg && cfg.reflexes && cfg.reflexes[bank]) || [];
  return Array.isArray(r) && r.length ? pickVaried(r, "reflex_" + key) : null;
}

// In-character terminal deflection — what scriptedReply degrades to so the
// final rung of the fallback ladder is never "I don't understand."
export function deflect() {
  return pick("deflect", "deflect") || null;
}

export function match(text, ctx = {}) {
  try {
    if (!cfg) return null;
    // Grounded substrate commands always win — reflex never eats a real query.
    if (ctx.grounded) return null;

    const t = String(text || "").trim();
    if (!t) return null;

    // 1. Gibberish — narrow, so it can't catch real words.
    if (isGibberish(t)) return pick("gibberish", "gibberish");

    // 2. Exact conversational repeat (only when not grounded — repeating a
    //    command is legitimate; repeating "tell me a joke" is the joke).
    if (ctx.lastText && norm(ctx.lastText) === norm(t)) {
      const r = pick("repeat", "repeat");
      if (r) return r;
    }

    // 3. The pokes — specific patterns, never tool-routable.
    for (const p of pokes) {
      if (p.re.test(t)) return pickVaried(p.replies, "poke_" + p.re.source.slice(0, 16));
    }

    // 4. Hostility — deflect with grace, last so a real ask is matched first.
    if (PROFANITY.test(t)) return pick("profanity", "profanity");

    return null;
  } catch (e) {
    log.warn("reflex.match failed — passing through", e);
    return null;
  }
}

log.boot("reflex module loaded");
