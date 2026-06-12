// inquiry.js — the dumb-but-curious inquiry frame (the "pattern of inquiry").
//
// When a visitor says something Line One can't just answer or act on, it gets
// CURIOUS instead of dumping a wall or refusing. It tracks up to ~3 things WITH
// the human (the visible working set), asks 1–3 madlib clarifying questions to
// clear the vector of uncertainty, then CONVERGES to a CTA (get them with Nick).
//
// Pure madlibs — reflection (the ELIZA trick) + robot heart, no model. N other
// dimensions stay available for inference upstream; this layer only ever
// surfaces the ~3 it's tracking, so the human never juggles more than a few
// things at once. That bound IS the design — and the determinism is the magic:
// it feels deeply engaged, but it's just slot-filling with charm.
//
// The caller resets the frame on a topic shift (a tool action, a greeting).
//
// Public API:
//   init(cfg)   -> void    (banks from scripted-fallback.json → persona.inquiry)
//   active()    -> bool
//   step(text)  -> string  (next madlib question, or the convergence + CTA)
//   reset()     -> void

import { pickVaried } from "./phrasing.js?v=v0.6.14";
import { make as makeLog } from "./log.js";
const log = makeLog("inquiry");

const MAX = 3; // never manage more than ~3 things with the human at once.
let frame = null; // { slots: [chunk, ...], asked: number }
let cfg = {};

// Defaults so the frame works even if the config bank is thin. The voice:
// curious, light, a little self-deprecating — and every dead end hands to Nick.
const DEFAULTS = {
  templates: [
    "{X}, huh? What're you actually trying to do?",
    "Ooh — {X}. What's the goal there?",
    "{X}… go on, I'm a curious little machine. What part matters most?",
    "Okay, {X}. Paint me the dream outcome?",
  ],
  nudges: [
    "Say more? Listening's most of what I'm good at.",
    "Beep — go on. What're you actually poking at?",
  ],
  converge: [
    "So: {X}. Honestly? That's a Nick conversation. Want his calendar — just say \"schedule\".",
    "Got it — {X}. That's past my pay grade (I don't get paid; I'm a robot). Nick's your guy → say \"schedule\".",
  ],
};

export function init(c) { cfg = (c && typeof c === "object") ? c : {}; log.boot("inquiry ready"); }
export function active() { return !!frame; }
export function reset() { frame = null; }

const bank = (k) => (Array.isArray(cfg[k]) && cfg[k].length ? cfg[k] : DEFAULTS[k]);
const fill = (tmpl, x) => String(tmpl).replace(/\{X\}/g, x);

// Dumb extraction: strip greeting / politeness / need-scaffolding, return the
// meaty remainder (the thing they're about). null if too thin or too long to
// reflect cleanly. The occasional slightly-wrong grab is a feature, not a bug —
// the deflection catches it and the imperfection is part of the charm.
function lift(text) {
  let t = String(text || "").trim();
  t = t.replace(/^(?:hi|hey|hello|so|ok|okay|well|um+|uh+|yeah|like|please)\b[\s,]*/i, "");
  t = t.replace(/^(?:i\s+(?:just\s+)?(?:want|need|wanna|would like|am trying|am looking|was wondering)\s+(?:to|for|about)?\s*)/i, "");
  t = t.replace(/^(?:can you|could you|do you|would you|how (?:do|can|would) i|i'd like to|help(?: me)?(?: with)?|tell me about|what about)\s*/i, "");
  t = t.replace(/[?.!,]+$/g, "").trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (t.length < 3 || words.length > 12) return null;
  return t;
}

export function step(text) {
  try {
    if (!frame) frame = { slots: [], asked: 0 };
    const chunk = lift(text);
    if (chunk) frame.slots.push(chunk);
    frame.asked++;
    // Converge once the vector is cleared (~3 things tracked) or we've asked
    // enough — then hand to Nick. One question, then commit; never an endless ask.
    if (frame.slots.length >= MAX || frame.asked >= MAX) {
      const recap = frame.slots.slice(-MAX).join(", ");
      reset();
      return fill(pickVaried(bank("converge"), "inq_conv"), recap || "what you're after");
    }
    if (!chunk) return pickVaried(bank("nudges"), "inq_nudge"); // couldn't grab — stay curious
    return fill(pickVaried(bank("templates"), "inq_tmpl"), chunk);
  } catch (e) {
    log.warn("inquiry.step failed", e);
    reset();
    return null;
  }
}

log.boot("inquiry module loaded");
