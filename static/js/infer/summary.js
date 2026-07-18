// infer/summary.js — the rolling summary (read-repair on a heartbeat).
//
// On a fixed beat, sweep everything written to the cache SINCE the last rollup
// and run ONE bulk 1.5B inference to consolidate it into a temporally-neutral
// summary record. This is the "backfill the summary log at regular beats" loop
// from the voice design — the diagram's Rolling Summary box. It's the right
// home for the expensive model: batched, background, off the realtime path.
//
// The summary is itself a cache record (kind: "summary"), so it joins memory —
// flux/recall can surface it. Per-turn entries stay (the realtime log); the
// summary is the consolidated tier above them.

import * as engine from "./engine.js?v=v0.6.56";
import * as db from "./db.js";
import * as codec from "./codec.js";
import { make as makeLog } from "../log.js";
const log = makeLog("summary");

const CFG = {
  // Observable in the capsule; the voice design's durability line is ~5 min —
  // bump INTERVAL_MS to 5*60*1000 for that. The summary consolidates whatever
  // has accrued since the last beat regardless of the rate.
  INTERVAL_MS: 90 * 1000,
  MIN_ENTRIES: 2, // don't summarize a single turn
};
export function configure(opts = {}) { for (const k in opts) if (k in CFG) CFG[k] = opts[k]; }
export function config() { return Object.assign({}, CFG); }

let lastTs = 0;
let timer = null;
let onRollup = null;

// One rollup pass: consolidate non-volatile, non-summary entries since the last
// beat into a single neutral summary. Returns the new record, or null if there
// wasn't enough to summarize / the model wasn't ready.
async function rollup() {
  if (!engine.isReady()) return null;
  const since = db.since(lastTs).filter((r) => r.kind !== "summary" && !r.volatile);
  if (since.length < CFG.MIN_ENTRIES) return null;

  const items = since.map((r) => {
    const dec = codec.decode(r.content || "");
    return "- " + r.canonical + ": " + (dec.answer || "");
  }).join("\n");

  const messages = [
    { role: "system", content:
      "Consolidate these recent Q&A entries into a brief summary of what was explored and concluded. " +
      "Use TEMPORALLY NEUTRAL language — state and topic, never 'just now' / 'recently' / 'today' / 'earlier'. " +
      "3-4 sentences. Invent nothing; only summarize what's given." },
    { role: "user", content: items },
  ];

  let text;
  try { text = (await engine.generate("realtime", messages, { temperature: 0.3, max_tokens: 220 }) || "").trim(); }
  catch (e) { log.warn("rollup generate failed", e); return null; }
  if (!text) return null;

  lastTs = Date.now();
  const rec = db.write({ kind: "summary", service: "summary", canonical: "rollup", tags: ["summary"], content: text, volatile: false });
  log.beat("rollup · consolidated " + since.length + " entries → summary (" + text.length + " chars)");
  if (typeof onRollup === "function") { try { onRollup(rec, since.length); } catch (e) { /* ignore */ } }
  return rec;
}

export function start(cb) {
  onRollup = cb || null;
  if (timer) return;
  lastTs = Date.now();
  timer = setInterval(() => rollup().catch((e) => log.warn("rollup tick", e)), CFG.INTERVAL_MS);
  log.beat("rolling summary started · beat " + (CFG.INTERVAL_MS / 1000) + "s");
}
export function stop() { if (timer) clearInterval(timer); timer = null; }
export async function runNow() { return rollup(); } // manual trigger for testing

if (typeof window !== "undefined") window.InferSummary = { start, stop, runNow, configure, config };
