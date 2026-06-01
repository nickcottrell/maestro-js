// infer/ingress.js — the 0.5B triage stage.
//
// One cheap call does four things: canonicalize (soften variance into a stable
// key), tag (the flux-capacitor index), rate complexity 1-5, and suggest a
// tool. A pure-JS GATE then maps rating/tool → route. The gate is the cost
// governor: simple turns take the fast path (DB hit or a direct 0.5B answer)
// and never wake the expensive 1.5B realtime stage; only complex/ambiguous
// turns escalate. Deterministic guards (smalltalk, regex tool match) skip the
// model entirely.

import * as engine from "./engine.js";
import * as spectral from "./spectral.js";
import { make as makeLog } from "../log.js";
const log = makeLog("ingress");

const CFG = {
  FAST_MAX_RATING: 3, // SUPERSEDED for the model path by the spectral gate
                      // (spectral.js THRESHOLD/MARGIN). Kept for reference.
  TOOL_MAX_RATING: 3, // a model-suggested tool only wins at/below this rating —
                      // grounded tools are simple lookups; complex turns go realtime
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

const SMALLTALK = /^\s*(hi|hey|hello|yo|sup|thanks?|thank you|ok(?:ay)?|cool|nice|great|who are you|what (?:can|else can) you do|what do you do|what are you|help|how are you|good (?:morning|afternoon|evening)|test(?:ing)?)\b/i;
const KEY = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");

// stem() — deterministic canonical normalizer so question-variants collapse to
// ONE cache key. Strips leading framing verbs and trailing format qualifiers,
// so "explain entropy in one sentence", "what is entropy", and "explain entropy"
// all reduce to "entropy" — while "is entropy reversible" keeps its distinct
// core. Transparent, no model. (The rich tags stay for flux retrieval.)
const LEAD = /^(?:please\s+)?(?:can you|could you|would you|tell me about|tell me|explain|describe|define|what is|what's|whats|what are|give me|how about|show me|i want to know|do you know)\s+/;
const TRAIL = /\s+(?:in one sentence|in a sentence|in short|in brief|briefly|simply|concisely|in detail|for me|please|exactly|quickly)$/;
function stem(s) {
  let t = KEY(s).replace(/[?.!,]+$/, "");
  let prev;
  do { prev = t; t = t.replace(LEAD, "").replace(TRAIL, "").trim(); } while (t !== prev && t);
  return t || KEY(s);
}
const STOP = new Set(["the","a","an","is","are","was","to","of","in","on","for","and","or","what","how","why","do","does","can","i","you","it","this","that","me","my","so","ok"]);

function autoTags(raw) {
  return [...new Set(String(raw).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !STOP.has(t)))].slice(0, 2);
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// featureComplexity(raw) → 0..1, FREE (no model). A cheap second opinion on how
// multi-step the request is, used to (a) blend with the model's rating for the
// spectral estimate and (b) gauge confidence by agreement with the model.
const PLAN_VERBS = /\b(plan|draft|outline|steps?|step-by-step|compare|analy[sz]e|assess|design|implement|migrate|strategy|list|break down|walk me through|evaluate|summari[sz]e|write)\b/g;
const SIMPLE_LEAD = /^(?:what is|what's|whats|define|who is|who's|when|where|which|is|are|does|do|can)\b/;
function featureComplexity(raw) {
  const t = KEY(raw);
  let c = 0;
  c += Math.min((t.match(PLAN_VERBS) || []).length, 3) * 0.18;
  const conj = (t.match(/\b(?:and|then|also|plus|after|before|while)\b/g) || []).length + (t.match(/,/g) || []).length;
  c += Math.min(conj, 3) * 0.1;
  if (t.length > 160) c += 0.2; else if (t.length > 80) c += 0.1;
  if (SIMPLE_LEAD.test(t)) c -= 0.3;
  return clamp01(c);
}

// classify(input, opts) → decision
//   opts.toolNames: string[]  · opts.regexRoute: fn(raw) -> {tool, args}|null
// decision = { canonical, tags[], rating, route:"fast"|"tool"|"realtime",
//              tool, args, via }
export async function classify(input, opts = {}) {
  const raw = String(input || "").trim();
  const toolNames = opts.toolNames || [];

  // Deterministic fast-paths — free, no model.
  if (SMALLTALK.test(raw)) {
    return decide({ canonical: KEY(raw), tags: ["smalltalk"], rating: 1, tool: null, route: "fast", via: "smalltalk" });
  }
  if (typeof opts.regexRoute === "function") {
    const r = opts.regexRoute(raw);
    if (r && r.tool && r.tool !== "converse") {
      return decide({ canonical: KEY(raw), tags: [r.tool], rating: 2, tool: r.tool, args: r.args || {}, route: "tool", via: "regex" });
    }
  }

  // The 0.5B triage call.
  if (engine.isReady()) {
    const p = await triage(raw, toolNames);
    if (p) {
      let tool = p.tool && toolNames.includes(p.tool) ? p.tool : null;
      const rating = clampRating(p.rating);
      const tags = p.tags && p.tags.length ? p.tags : autoTags(raw);

      // Tool wins only on low-rating turns (grounded tools are simple lookups).
      if (tool && rating <= CFG.TOOL_MAX_RATING) {
        return decide({ canonical: p.canonical || KEY(raw), tags, rating, tool, args: {}, route: "tool", via: "0.5b" });
      }
      tool = null;

      // SPECTRAL route gate (soft-bool). Estimate = blend of the model rating
      // and free feature-complexity; confidence = how much they AGREE. The band
      // widens when they disagree, so boundary cases get a policy (escalate)
      // instead of a coin flip on a noisy integer.
      const modelC = (rating - 1) / 4;
      const featC = featureComplexity(raw);
      const estimate = 0.5 * modelC + 0.5 * featC;
      const confidence = 1 - Math.abs(modelC - featC);
      const read = spectral.gate(estimate, confidence);
      const route = spectral.resolve(read) === "high" ? "realtime" : "fast";
      return decide({ canonical: p.canonical || KEY(raw), tags, rating, tool, args: {}, route, spectral: read, via: "0.5b" });
    }
  }

  // No model / triage failed → treat as a simple chat turn.
  return decide({ canonical: KEY(raw), tags: autoTags(raw), rating: 2, tool: null, args: {}, route: "fast", via: "fallback" });
}

async function triage(raw, toolNames) {
  const menu = toolNames.length ? toolNames.join(", ") : "(none)";
  const messages = [
    { role: "system", content:
      "Triage the user message. Output ONLY JSON: " +
      "{\"canonical\":\"<short lowercase filler-free restatement>\",\"tags\":[\"topic\"],\"rating\":<1-5>,\"tool\":\"<name or null>\"}.\n" +
      "rating = HOW MANY STEPS to answer, NOT how advanced the topic is. An advanced topic answered in one shot is still low.\n" +
      "  1 = greeting/trivial. 2 = a single fact, definition, or yes/no (even on a hard topic). 3 = one question needing a short explanation. 4-5 = multi-step, planning, or several sub-tasks.\n" +
      "tags: 1-3 lowercase topic words. tool: one of [" + menu + "] ONLY if the message clearly needs that live data, else null.\n" +
      "Examples:\n" +
      "\"hey what's heating up\" => {\"canonical\":\"what is hot\",\"tags\":[\"status\",\"hot\"],\"rating\":2,\"tool\":\"whats_hot\"}\n" +
      "\"explain entropy simply\" => {\"canonical\":\"explain entropy\",\"tags\":[\"physics\"],\"rating\":2,\"tool\":\"null\"}\n" +
      "\"is entropy reversible?\" => {\"canonical\":\"is entropy reversible\",\"tags\":[\"physics\"],\"rating\":2,\"tool\":\"null\"}\n" +
      "\"how does a transformer model work\" => {\"canonical\":\"how transformers work\",\"tags\":[\"ml\"],\"rating\":3,\"tool\":\"null\"}\n" +
      "\"draft a step-by-step plan to migrate the vault and assess risks\" => {\"canonical\":\"plan vault migration with risks\",\"tags\":[\"vault\",\"planning\"],\"rating\":5,\"tool\":\"null\"}" },
    { role: "user", content: raw },
  ];
  let out;
  try { out = await engine.generate("ingress", messages, { temperature: 0.0, max_tokens: 90 }); }
  catch (e) { log.warn("triage call failed", e); return null; }
  try {
    const m = String(out || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    const o = JSON.parse(m[0]);
    let tool = o.tool && typeof o.tool === "string" ? o.tool.trim() : "";
    if (tool === "null" || tool === "none" || tool === "converse") tool = "";
    return {
      canonical: typeof o.canonical === "string" ? KEY(o.canonical) : "",
      tags: Array.isArray(o.tags) ? o.tags.map((t) => String(t).toLowerCase()).filter(Boolean).slice(0, 3) : [],
      rating: o.rating,
      tool: tool || null,
    };
  } catch (e) { return null; }
}

function clampRating(r) { r = parseInt(r, 10); if (!isFinite(r)) return 3; return Math.max(1, Math.min(5, r)); }

function decide(d) {
  // Normalize the cache key last, so every path (model / regex / fallback)
  // benefits and variants collapse to one entry.
  d.canonical = stem(d.canonical);
  const sp = d.spectral ? " · " + d.spectral.hex + "[" + d.spectral.side + " e" + d.spectral.estimate.toFixed(2) + " c" + d.spectral.confidence.toFixed(2) + "]" : "";
  log.beat("classify \"" + String(d.canonical).slice(0, 24) + "\" → " + d.route + (d.tool ? "/" + d.tool : "") + " · r" + d.rating + " · #" + (d.tags || []).join(" #") + sp + " (" + d.via + ")");
  return d;
}

if (typeof window !== "undefined") {
  window.InferIngress = { classify, configure, config };
}
