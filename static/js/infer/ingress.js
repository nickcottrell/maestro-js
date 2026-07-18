// infer/ingress.js — the 0.5B triage stage.
//
// One cheap call does four things: canonicalize (soften variance into a stable
// key), tag (the flux-capacitor index), rate complexity 1-5, and suggest a
// tool. A pure-JS GATE then maps rating/tool → route. The gate is the cost
// governor: simple turns take the fast path (DB hit or a direct 0.5B answer)
// and never wake the expensive 1.5B realtime stage; only complex/ambiguous
// turns escalate. Deterministic guards (smalltalk, regex tool match) skip the
// model entirely.

import * as engine from "./engine.js?v=v0.6.56";
import * as spectral from "./spectral.js";
import * as embed from "./embed.js";
import { make as makeLog } from "../log.js";
const log = makeLog("ingress");

const CFG = {
  FAST_MAX_RATING: 3, // SUPERSEDED for the model path by the spectral gate
                      // (spectral.js THRESHOLD/MARGIN). Kept for reference.
  TOOL_MAX_RATING: 3, // (legacy) — model tool-routing dropped; tools are regex-only now
  RISK_THRESHOLD: 0.5, // correctness-risk band center — above → escalate a simple
                       // turn to the 1.5B (checkable yes/no facts)
  TOOL_STEER_THRESHOLD: 0.42, // cosine band center for routing a query to a tool
                              // by its steer vector; boundary/low stays chat
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

// NOTE: "help" is deliberately NOT here — it's a registered tool with a
// deterministic command-list answer. This smalltalk guard runs before the regex
// tool router below, so listing "help" here intercepted it and routed it to the
// model instead of the help tool. Capability asks ("what can you do") stay.
const SMALLTALK = /^\s*(hi|hey|hello|yo|sup|thanks?|thank you|ok(?:ay)?|cool|nice|great|who are you|what (?:can|else can) you do|what do you do|what are you|how are you|good (?:morning|afternoon|evening)|test(?:ing)?)\b/i;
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

// correctnessRisk(raw) → 0..1, FREE. The risk that a cheap-and-confident answer
// is plausibly WRONG — the entropy/Tenet case. Highest for yes/no polarity
// claims about checkable facts (where flipping the answer is catastrophic),
// lowest for subjective/open questions (where any reasonable answer is fine).
// This is the second spectral axis: complexity asks "is it hard?", this asks
// "will the 0.5B be confidently wrong?"
const POLARITY_LEAD = /^(?:is|are|was|were|does|do|did|can|could|will|would|should|has|have|had|isn'?t|aren'?t|don'?t|won'?t)\b/;
const FACTCHECK = /\b(true|false|correct|incorrect|right|wrong|real|reversible|irreversible|possible|impossible|safe|legal|valid|accurate|exists?|cause[sd]?|equals?|same|greater|faster|larger)\b/;
const FACTUAL_LOOKUP = /^(?:what is|what's|whats|define|how many|how much|when did|when was|who |where is)\b/;
const SUBJECTIVE = /\b(think|opinion|feel|prefer|favou?rite|should i|recommend|suggest|better than|your take)\b/;
function correctnessRisk(raw) {
  const t = KEY(raw);
  let r = 0;
  if (POLARITY_LEAD.test(t)) r += 0.55; // yes/no claim — a binary fact to get right
  if (FACTCHECK.test(t)) r += 0.30;     // explicit fact-check / assertion vocabulary
  if (FACTUAL_LOOKUP.test(t)) r += 0.25; // specific factual lookup (numbers, names)
  if (SUBJECTIVE.test(t)) r -= 0.40;    // subjective/open → no single truth → low risk
  return clamp01(r);
}

// classify(input, opts) → decision
//   opts.regexRoute: fn(raw) -> {tool, args}|null  — the ONLY tool router.
// decision = { canonical, tags[], rating, route:"fast"|"tool"|"realtime",
//              tool, args, via, spectral? }
export async function classify(input, opts = {}) {
  const raw = String(input || "").trim();

  // Smalltalk → chat, free.
  if (SMALLTALK.test(raw)) {
    return decide({ canonical: KEY(raw), tags: ["smalltalk"], rating: 1, tool: null, route: "fast", via: "smalltalk" });
  }

  // Explicit parameterized commands (regex extracted real args — "status on X",
  // "note on X: Y") are precise command syntax; trust regex for those (it also
  // gets the args embeddings can't). Args-bearing only.
  const rq = (typeof opts.regexRoute === "function") ? opts.regexRoute(raw) : null;
  if (rq && rq.tool && rq.tool !== "converse" && rq.args && Object.values(rq.args).some((v) => v)) {
    return decide({ canonical: KEY(raw), tags: [rq.tool], rating: 2, tool: rq.tool, args: rq.args, route: "tool", via: "regex-cmd" });
  }

  // KEYWORD FAST-PATH — a no-arg regex match (detectIntent's weighted keyword
  // scorer: "hot", "drifting", "routines") is HIGH-PRECISION and robust to
  // filler. "what's hot right now?" scores hot=3 here but only 0.23 on the steer
  // vector — short-query embeddings are noisy. So the regex is the workhorse for
  // keyworded tools; embed-steer below is the SUPPLEMENT for keyword-less
  // phrasings ("anything losing steam?") the scorer can't catch.
  if (rq && rq.tool && rq.tool !== "converse") {
    return decide({ canonical: KEY(raw), tags: [rq.tool], rating: 2, tool: rq.tool, args: rq.args || {}, route: "tool", via: "regex" });
  }

  // SPECTRAL TOOL-STEERING — only reached when the keyword scorer found no
  // trigger word. Match the query to tool steer vectors; soft band (confidence =
  // margin over runner-up). Boundary or low STAYS CHAT (no routing on a weak
  // guess).
  let steerNear = null; // best tool match that did NOT clear the band — for diagnosis
  if (embed.isReady()) {
    const m = await embed.matchTool(raw);
    if (m && m.tool) {
      const conf = Math.max(0, Math.min(1, m.margin * 4));
      const g = spectral.gate(m.similarity, conf, { threshold: CFG.TOOL_STEER_THRESHOLD, margin: 0.06 });
      if (g.side === "high") {
        return decide({ canonical: KEY(raw), tags: [m.tool], rating: 2, tool: m.tool, args: {}, route: "tool", steer: { similarity: m.similarity, runnerUp: m.runnerUp }, via: "steer" });
      }
      // Didn't clear — record the near-miss so chat lines show what almost matched.
      steerNear = { tool: m.tool, similarity: m.similarity, side: g.side };
    }
  }

  // The 0.5B triage call.
  if (engine.isReady()) {
    const p = await triage(raw);
    if (p) {
      const rating = clampRating(p.rating);
      const tags = p.tags && p.tags.length ? p.tags : autoTags(raw);

      // Tool routing is DETERMINISTIC-ONLY (the regex fast-path above). The
      // 0.5B's tool suggestion is not honored — it mis-routes badly (e.g.
      // "consciousness" -> whats_drifting, "summarize notes" -> project_details)
      // AND mis-routes bypass the spectral gate. So the model path always goes
      // chat → SPECTRAL route gate (soft-bool): estimate = blend of model rating
      // + free feature-complexity; confidence = how much they AGREE; the band
      // widens on disagreement so boundary cases get a policy, not a coin flip.
      // (Model tool-routing returns later as spectral tool-matching — query hex
      // vs tool hex by colorspace distance — not a 0.5B emitting a name.)
      const modelC = (rating - 1) / 4;
      const featC = featureComplexity(raw);
      const estimate = 0.5 * modelC + 0.5 * featC;
      const confidence = 1 - Math.abs(modelC - featC);
      const read = spectral.gate(estimate, confidence);
      let route = spectral.resolve(read) === "high" ? "realtime" : "fast";

      // Correctness-risk axis — escalate checkable yes/no facts to the 1.5B even
      // when simple. The 0.5B is confidently wrong on these (entropy/Tenet);
      // the 1.5B is far more reliable and yes/no answers are cheap. Boundary on
      // this axis escalates too (when unsure if it's risky, be safe).
      const riskEst = correctnessRisk(raw);
      const riskRead = spectral.gate(riskEst, 0.8, { threshold: CFG.RISK_THRESHOLD, margin: 0.1 });
      const riskHigh = riskRead.side === "high" || riskRead.side === "boundary";
      let escalated = false;
      if (route === "fast" && riskHigh) { route = "realtime"; escalated = true; }

      // SEMANTIC SWATCH: H = domain (nearest embedding anchor), S = belonging,
      // L = escalation pressure (how much it wants the 1.5B = max of complexity
      // & risk). Falls back to the complexity-only hex until the embedder loads.
      const escalation = Math.max(read.estimate, riskEst);
      // Probe the TAGS (the 0.5B's distilled topic words) for domain hue — they
      // match the anchor granularity far better than the full phrase (which
      // dilutes the domain signal). Canonical is the fallback / reserved for flux.
      const domainProbe = tags.length ? tags.join(" ") : (p.canonical || KEY(raw));
      const th = await embed.topicHue(domainProbe);
      const swatch = composeSwatch(th, read, escalation);

      return decide({ canonical: p.canonical || KEY(raw), tags, rating, tool: null, args: {}, route, spectral: swatch, risk: { estimate: riskEst, hex: riskRead.hex, escalated }, steerNear, via: "0.5b" });
    }
  }

  // No model / triage failed → treat as a simple chat turn.
  return decide({ canonical: KEY(raw), tags: autoTags(raw), rating: 2, tool: null, args: {}, route: "fast", steerNear, via: "fallback" });
}

async function triage(raw) {
  // Canonical + tags + rating ONLY. Tool routing is deterministic (regex), so
  // the 0.5B doesn't juggle it — and is sharper at the rest for it.
  const messages = [
    { role: "system", content:
      "Triage the user message. Output ONLY JSON: " +
      "{\"canonical\":\"<short lowercase filler-free restatement>\",\"tags\":[\"topic\"],\"rating\":<1-5>}.\n" +
      "canonical: keep the core ask in plain words — DO NOT invent snake_case identifiers.\n" +
      "rating = HOW MANY STEPS to answer, NOT how advanced the topic is. An advanced topic answered in one shot is still low.\n" +
      "  1 = greeting/trivial. 2 = a single fact, definition, or yes/no (even on a hard topic). 3 = one question needing a short explanation. 4-5 = multi-step, planning, or several sub-tasks.\n" +
      "tags: 1-3 lowercase topic words.\n" +
      "Examples:\n" +
      "\"explain entropy simply\" => {\"canonical\":\"explain entropy\",\"tags\":[\"physics\"],\"rating\":2}\n" +
      "\"is entropy reversible?\" => {\"canonical\":\"is entropy reversible\",\"tags\":[\"physics\"],\"rating\":2}\n" +
      "\"how does a transformer model work\" => {\"canonical\":\"how transformers work\",\"tags\":[\"ml\"],\"rating\":3}\n" +
      "\"list the steps to set up the vault, then verify each\" => {\"canonical\":\"steps to set up and verify the vault\",\"tags\":[\"vault\"],\"rating\":5}\n" +
      "\"draft a step-by-step plan to migrate the vault and assess risks\" => {\"canonical\":\"plan vault migration with risks\",\"tags\":[\"vault\",\"planning\"],\"rating\":5}" },
    { role: "user", content: raw },
  ];
  let out;
  try { out = await engine.generate("ingress", messages, { temperature: 0.0, max_tokens: 80 }); }
  catch (e) { log.warn("triage call failed", e); return null; }
  try {
    const m = String(out || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    const o = JSON.parse(m[0]);
    return {
      canonical: typeof o.canonical === "string" ? KEY(o.canonical) : "",
      tags: Array.isArray(o.tags) ? o.tags.map((t) => String(t).toLowerCase()).filter(Boolean).slice(0, 3) : [],
      rating: o.rating,
    };
  } catch (e) { return null; }
}

function clampRating(r) { r = parseInt(r, 10); if (!isFinite(r)) return 3; return Math.max(1, Math.min(5, r)); }

// Compose the swatch from the semantic hue (if the embedder is ready) + the
// routing read. H = domain hue, S = belonging (15-95%), L = escalation (light =
// easy, darker = wants the 1.5B). Carries the routing read fields too, so the
// panel keeps showing side/estimate/confidence. Falls back to the complexity
// hex when embeddings aren't ready yet.
function composeSwatch(th, read, escalation) {
  const base = { side: read.side, estimate: read.estimate, confidence: read.confidence, escalation };
  if (th) {
    const S = Math.round(Math.max(15, Math.min(95, th.belonging * 150)));
    const L = Math.round(40 + (1 - escalation) * 28); // 40 (heavy/realtime) .. 68 (light/fast)
    return Object.assign(base, { hex: spectral.hsl(th.hue, S, L), domain: th.domain, belonging: th.belonging });
  }
  return Object.assign(base, { hex: read.hex, domain: null, belonging: null });
}

function decide(d) {
  // Normalize the cache key last, so every path (model / regex / fallback)
  // benefits and variants collapse to one entry.
  d.canonical = stem(d.canonical);
  const sp = d.spectral ? " · " + d.spectral.hex + "[" + (d.spectral.domain ? d.spectral.domain + " b" + (d.spectral.belonging || 0).toFixed(2) + " " : "") + d.spectral.side + " e" + d.spectral.estimate.toFixed(2) + " esc" + (d.spectral.escalation != null ? d.spectral.escalation.toFixed(2) : "?") + "]" : "";
  const rk = d.risk && d.risk.escalated ? " · ⚠risk " + d.risk.estimate.toFixed(2) + "→1.5B" : "";
  const nr = d.steerNear ? " · ~" + d.steerNear.tool + "(" + d.steerNear.similarity.toFixed(2) + " " + d.steerNear.side + ")" : "";
  log.beat("classify \"" + String(d.canonical).slice(0, 24) + "\" → " + d.route + (d.tool ? "/" + d.tool : "") + " · r" + d.rating + " · #" + (d.tags || []).join(" #") + sp + rk + nr + " (" + d.via + ")");
  return d;
}

if (typeof window !== "undefined") {
  window.InferIngress = { classify, configure, config };
}
