// infer/flux.js — the FLUX CAPACITOR.
//
// The realtime, queryable context the workhorse model retrieves from before it
// answers. A view over the Virtual DB's recent window with TRANSPARENT,
// inspectable retrieval: ingress tags every entry on write, and retrieval ranks
// by tag overlap + keyword overlap + recency. Every hit carries a `why` (which
// tags / keywords matched), so a retrieval is always explainable — the
// principled, transparent posture, no opaque embedding math.
//
// This is a tunable submodule. Knobs: window, max-context, min-score, weights.
// The retrieve() interface is the seam — swap tag/keyword scoring for embedding
// cosine later and nothing upstream changes.

import * as db from "./db.js";
import { make as makeLog } from "../log.js";
const log = makeLog("flux");

const CFG = {
  WINDOW_MS: 5 * 60 * 1000, // realtime horizon
  MAX_CONTEXT: 4,           // most relevant entries returned (denser context)
  MIN_SCORE: 2,             // relevance floor: a TAG match (=2) or >=2 keyword
                            // overlaps. Cuts single-shared-word noise.
  TAG_WEIGHT: 2,            // a shared tag is worth this many keyword hits
  CANON_KW_WEIGHT: 2,       // a query word matching the entry's CANONICAL (its
                            // topic identity) is as strong as a tag — tags are
                            // noisy (0.5B inconsistent), so the topic word carries.
  RECENCY_WEIGHT: 0.5,      // tie-breaker nudge for newer entries (never qualifies alone)
};

export function configure(opts = {}) {
  for (const k in opts) if (k in CFG) CFG[k] = opts[k];
  log.info("configured · " + JSON.stringify(CFG));
}
export function config() { return Object.assign({}, CFG); }

const STOP = new Set(["the", "a", "an", "is", "are", "was", "were", "to", "of", "in", "on", "for", "and", "or", "but", "what", "how", "why", "do", "does", "did", "can", "could", "i", "you", "it", "this", "that", "me", "my", "so", "ok", "okay"]);

function tokenize(s) {
  return String(s || "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}
function uniq(arr) { return [...new Set(arr)]; }

// Shared scorer: tag overlap + canonical (topic) match + content match + recency.
function scoreOver(candidates, query, tags, max) {
  const qTokens = uniq(tokenize(query));
  const tagSet = new Set((tags || []).map((t) => String(t).toLowerCase()));
  const newest = candidates.reduce((m, r) => Math.max(m, r.ts), 0) || 1;
  return candidates
    .map((r) => {
      const tagHits = (r.tags || []).filter((t) => tagSet.has(String(t).toLowerCase()));
      const canonTokens = uniq(tokenize(r.canonical || ""));
      const contentTokens = uniq(tokenize(r.content || ""));
      const canonHits = qTokens.filter((t) => canonTokens.includes(t));
      const contentHits = qTokens.filter((t) => contentTokens.includes(t) && !canonTokens.includes(t));
      const recency = newest > 0 ? (r.ts / newest) * CFG.RECENCY_WEIGHT : 0;
      const score = tagHits.length * CFG.TAG_WEIGHT + canonHits.length * CFG.CANON_KW_WEIGHT + contentHits.length + recency;
      return { record: r, score, why: { tags: tagHits, keywords: uniq([...canonHits, ...contentHits]) } };
    })
    .filter((s) => s.score >= CFG.MIN_SCORE)
    .sort((a, b) => b.score - a.score || b.record.ts - a.record.ts)
    .slice(0, max);
}

// retrieve(query, tags) → relevant entries in the RECENT window, for feeding the
// realtime model context. [{ record, score, why }], best first.
export function retrieve(query, tags = []) {
  const scored = scoreOver(db.recent(CFG.WINDOW_MS), query, tags, CFG.MAX_CONTEXT);
  log.info("retrieve \"" + String(query).slice(0, 30) + "\" → " + scored.length + " relevant");
  return scored;
}

// searchAll(query, tags, max) → relevant entries across the WHOLE cache, for the
// user-facing recall skill (memory, not just the realtime window).
export function searchAll(query, tags = [], max = 5) {
  return scoreOver(db.all(), query, tags, max);
}

// Render retrieved entries as a compact context block for the model prompt.
// (Will later read the codec shorthand instead of raw content — same interface.)
export function asContext(hits) {
  if (!hits || !hits.length) return "";
  return hits
    .map((h) => "- (" + h.record.canonical + ") " + String(h.record.content || "").slice(0, 120))
    .join("\n");
}

if (typeof window !== "undefined") {
  window.InferFlux = { retrieve, searchAll, asContext, configure, config };
}
