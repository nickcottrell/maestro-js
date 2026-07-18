// infer/realtime.js — the workhorse stage.
//
// Takes the canonical query + the flux-retrieved context and produces a TERSE
// answer core (the codec's `a:` field — compressed, not surface prose). Uses
// the realtime model (1.5B) for escalated turns, or the ingress model (0.5B)
// for fast turns the gate decided are simple. best-of-N is here and tunable;
// it starts at 1 (prove the flux context helps before paying for sampling).
//
// Tunable submodule — best-of, max-tokens, temperature, context use are config.

import * as engine from "./engine.js?v=v0.6.56";
import * as flux from "./flux.js";
import { make as makeLog } from "../log.js";
const log = makeLog("realtime");

const CFG = {
  BEST_OF: 1,        // sample N, keep the best (1 = no sampling). Raise to trade latency for quality.
  MAX_TOKENS: 160,
  TEMPERATURE: 0.3,
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

// answer(canonical, hits, opts) → terse answer core string.
//   opts.fast → use the 0.5B (ingress model) instead of the 1.5B.
export async function answer(canonical, hits, opts = {}) {
  const role = opts.fast ? "ingress" : "realtime";
  const context = flux.asContext(hits);
  // opts.systemPreamble carries the caller's identity + grounding facts (e.g.
  // Line One's "who is Nick" knowledge). Without it this stage has no idea who
  // anyone is and a small model will confabulate — so it leads the prompt.
  // opts.expansive → a discussion turn that wants a real reading, not a terse
  // core: give it room (2–4 sentences) and drop the compression instruction that
  // otherwise flattens answers to one echoed line.
  const tail = opts.expansive
    ? "Answer thoughtfully and specifically in two to four sentences — offer a genuine reading, not a summary or a one-line echo."
    : "Answer the user concisely and factually in one or two sentences. Be terse — " +
      "this is a compressed answer core, not prose.";
  const sys =
    (opts.systemPreamble ? opts.systemPreamble + "\n\n" : "") +
    tail +
    (context ? "\nRelevant recent context (may help):\n" + context : "");
  const messages = [{ role: "system", content: sys }, { role: "user", content: canonical }];

  const n = Math.max(1, CFG.BEST_OF | 0);
  const cands = [];
  for (let i = 0; i < n; i++) {
    try {
      const out = (await engine.generate(role, messages, {
        temperature: i === 0 ? CFG.TEMPERATURE : Math.min(0.9, CFG.TEMPERATURE + 0.3 * i),
        max_tokens: opts.expansive ? 320 : CFG.MAX_TOKENS,
      }) || "").trim();
      if (out) cands.push(out);
    } catch (e) { log.warn("generate failed (cand " + i + ")", e); }
  }
  if (!cands.length) return "";
  // best-of pick: for now, prefer the most substantive non-empty candidate.
  // (A judge pass can replace this scorer later — same interface.)
  cands.sort((a, b) => score(b) - score(a));
  log.info("answer · role=" + role + " · ctx=" + (hits ? hits.length : 0) + " · best-of=" + n + " → " + cands[0].length + " chars");
  return cands[0];
}

// Cheap heuristic scorer: reward a concise-but-substantive answer, penalize
// refusal/echo. Placeholder for a model-judge best-of later.
function score(s) {
  const len = s.length;
  let v = Math.min(len, 240) - Math.max(0, len - 240) * 0.5; // sweet spot ~ up to 240 chars
  if (/^(i (can'?t|cannot|don'?t)|sorry|as an ai)/i.test(s)) v -= 200;
  return v;
}

if (typeof window !== "undefined") {
  window.InferRealtime = { answer, configure, config };
}
