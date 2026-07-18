// infer/pipeline.js — wires the stages into one loop.
//
//   input → ingress (rate/route/tag) → [cache? | tool | realtime] → egress → reply
//
// The cost governor lives in the route from ingress: "fast" turns use the 0.5B
// (or a DB hit), "tool" turns run fresh (volatile), "realtime" turns retrieve
// flux context and run the 1.5B. Every non-volatile answer crystallizes into
// the Virtual DB keyed by canonical, so repeats serve from cache (realtime).

import * as ingress from "./ingress.js?v=v0.6.56";
import * as flux from "./flux.js";
import * as realtime from "./realtime.js?v=v0.6.56";
import * as egress from "./egress.js";
import * as codec from "./codec.js";
import * as db from "./db.js";
import { make as makeLog } from "../log.js";
const log = makeLog("pipeline");

// run(input, opts) → { reply, source, decision, hits, hit }
//   opts.tools: { name: async fn(args) -> string }  (injected — keeps infer/ pure)
//   opts.regexRoute: fn(raw) -> {tool,args}|null  (optional deterministic fast-path)
export async function run(input, opts = {}) {
  const tools = opts.tools || {};
  const toolNames = Object.keys(tools);

  const decision = await ingress.classify(input, { toolNames, regexRoute: opts.regexRoute });

  // Forced grounded lane (e.g. a tape-deck Discuss session): every turn is a
  // question about the passage — never a tool, never the 0.5B fast lane, never a
  // stale cache hit. Pin the route to realtime (1.5B) with the caller's preamble.
  if (opts.forceRoute) { decision.route = opts.forceRoute; decision.tool = null; }

  // Cache check — knowledge turns only (tool turns are volatile/fresh), and
  // never on a forced route (the moment is volatile — regenerate every time).
  if (decision.route !== "tool" && !opts.forceRoute) {
    const cached = db.lookup(decision.canonical);
    if (cached) {
      const dec = codec.decode(cached.content);
      // Only serve a cache hit that carries a real answer. An empty answer core
      // is a failed generation that should never have been cached — treat it as
      // a miss and regenerate. NEVER fall back to cached.content: that is the
      // raw codec shorthand (the wire format), not surface prose.
      if (dec.answer && dec.answer.trim()) {
        log.beat("DB HIT · \"" + decision.canonical + "\" · realtime serve");
        return { reply: dec.answer, source: "db", decision, hits: [], hit: true };
      }
      log.warn("DB hit skipped · \"" + decision.canonical + "\" · empty answer core — regenerating");
    }
  }

  // Tool route — run fresh against live substrate, record volatile.
  if (decision.route === "tool") {
    const fn = tools[decision.tool];
    let result;
    try { result = fn ? await fn(decision.args || {}) : "(tool '" + decision.tool + "' unavailable)"; }
    catch (e) { result = "(tool '" + decision.tool + "' failed: " + e.message + ")"; }
    egress.mint(decision, result, { service: decision.tool, volatile: true });
    return { reply: result, source: "tool", decision, hits: [] };
  }

  // fast | realtime — retrieve flux context, answer, crystallize.
  const hits = flux.retrieve(decision.canonical, decision.tags);
  const ans = await realtime.answer(decision.canonical, hits, { fast: decision.route === "fast", systemPreamble: opts.systemPreamble, expansive: opts.expansive });
  // A forced (piece-discuss) turn is moment-specific — grounded on THIS passage,
  // not general knowledge. Mark it volatile like a tool result so it never
  // crystallizes into the cache and poisons later non-piece turns keyed by the
  // same canonical ("why", "who is X"). This is the DB-taint fix.
  const minted = egress.mint(decision, ans, { service: "chat", volatile: !!opts.forceRoute });
  return { reply: minted.reply, source: decision.route, decision, hits };
}

if (typeof window !== "undefined") {
  window.InferPipeline = { run };
}
