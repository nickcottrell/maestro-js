// infer/egress.js — the output stage.
//
// Mints the "what happened" record: encodes the answer core + ingress metadata
// into the codec shorthand, writes it to the Virtual DB (which also emits the
// Console MOCK line), and returns the surface reply. For now the surface reply
// IS the answer core; a later talk-bot pass can expand the shorthand to fuller
// prose via codec.decode — the seam is here.

import * as codec from "./codec.js";
import * as db from "./db.js";
import { make as makeLog } from "../log.js";
const log = makeLog("egress");

// mint(decision, answer, opts) → { reply, shorthand, record }
//   stores content = the dense shorthand (so flux retrieves over compact lines);
//   volatile records (live-substrate tool results) are never served from cache.
export function mint(decision, answer, opts = {}) {
  const rec = {
    canonical: decision.canonical,
    tags: decision.tags || [],
    rating: decision.rating,
    tool: decision.tool || null,
    answer: answer || "",
  };
  const shorthand = codec.encode(rec);
  // A record with no answer is a failed generation, not knowledge. Mark it
  // volatile so the cache never serves it — otherwise one empty answer poisons
  // every future lookup for that canonical (db.lookup skips volatile records).
  const hasAnswer = !!(rec.answer && String(rec.answer).trim());
  const record = db.write({
    kind: opts.kind || "turn",
    service: opts.service || (decision.tool ? decision.tool : "chat"),
    canonical: rec.canonical,
    tags: rec.tags,
    rating: rec.rating,
    content: shorthand,
    volatile: opts.volatile != null ? opts.volatile : (!!decision.tool || !hasAnswer),
  });
  log.beat("mint · " + record.service + " · \"" + rec.canonical + "\"" + (record.volatile ? " (volatile)" : ""));
  return { reply: answer, shorthand, record };
}

if (typeof window !== "undefined") {
  window.InferEgress = { mint };
}
