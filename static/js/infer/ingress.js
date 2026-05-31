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
import { make as makeLog } from "../log.js";
const log = makeLog("ingress");

const CFG = {
  FAST_MAX_RATING: 2, // rating <= this → fast path; above → escalate to realtime
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

const SMALLTALK = /^\s*(hi|hey|hello|yo|sup|thanks?|thank you|ok(?:ay)?|cool|nice|great|who are you|what (?:can|else can) you do|what do you do|what are you|help|how are you|good (?:morning|afternoon|evening)|test(?:ing)?)\b/i;
const KEY = (s) => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
const STOP = new Set(["the","a","an","is","are","was","to","of","in","on","for","and","or","what","how","why","do","does","can","i","you","it","this","that","me","my","so","ok"]);

function autoTags(raw) {
  return [...new Set(String(raw).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !STOP.has(t)))].slice(0, 2);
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
      const tool = p.tool && toolNames.includes(p.tool) ? p.tool : null;
      const rating = clampRating(p.rating);
      const route = tool ? "tool" : (rating <= CFG.FAST_MAX_RATING ? "fast" : "realtime");
      const tags = p.tags && p.tags.length ? p.tags : autoTags(raw);
      return decide({ canonical: p.canonical || KEY(raw), tags, rating, tool, args: {}, route, via: "0.5b" });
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
      "rating: 1 = trivial/greeting, 3 = a normal question, 5 = multi-step/complex.\n" +
      "tags: 1-3 lowercase topic words. tool: one of [" + menu + "] ONLY if the message clearly needs that live data, else null.\n" +
      "Examples:\n" +
      "\"hey what's heating up\" => {\"canonical\":\"what is hot\",\"tags\":[\"status\",\"hot\"],\"rating\":2,\"tool\":\"whats_hot\"}\n" +
      "\"explain entropy simply\" => {\"canonical\":\"explain entropy\",\"tags\":[\"physics\"],\"rating\":2,\"tool\":\"null\"}\n" +
      "\"draft a plan to migrate the vault and check risks\" => {\"canonical\":\"plan vault migration with risks\",\"tags\":[\"vault\",\"planning\"],\"rating\":5,\"tool\":\"null\"}" },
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
  log.beat("classify \"" + String(d.canonical).slice(0, 24) + "\" → " + d.route + (d.tool ? "/" + d.tool : "") + " · r" + d.rating + " · #" + (d.tags || []).join(" #") + " (" + d.via + ")");
  return d;
}

if (typeof window !== "undefined") {
  window.InferIngress = { classify, configure, config };
}
