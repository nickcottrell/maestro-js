// infer/pipeline.js — wires the stages into one loop.
//
//   input → ingress (rate/route/tag) → [cache? | tool | realtime] → egress → reply
//
// The cost governor lives in the route from ingress: "fast" turns use the 0.5B
// (or a DB hit), "tool" turns run fresh (volatile), "realtime" turns retrieve
// flux context and run the 1.5B. Every non-volatile answer crystallizes into
// the Virtual DB keyed by canonical, so repeats serve from cache (realtime).

import * as ingress from "./ingress.js";
import * as flux from "./flux.js";
import * as realtime from "./realtime.js";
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

  // Cache check — knowledge turns only (tool turns are volatile/fresh).
  if (decision.route !== "tool") {
    const cached = db.lookup(decision.canonical);
    if (cached) {
      const dec = codec.decode(cached.content);
      log.beat("DB HIT · \"" + decision.canonical + "\" · realtime serve");
      return { reply: dec.answer || cached.content, source: "db", decision, hits: [], hit: true };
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
  const ans = await realtime.answer(decision.canonical, hits, { fast: decision.route === "fast" });
  const minted = egress.mint(decision, ans, { service: "chat" });
  return { reply: minted.reply, source: decision.route, decision, hits };
}

if (typeof window !== "undefined") {
  window.InferPipeline = { run };
}
