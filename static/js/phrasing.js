// phrasing.js — variety mechanics for conversational output.
//
// Pure utility: no substrate, no DOM, no model. You hand it pools of strings,
// it hands back non-repeating picks. The chat brain (drawer-chat.js) supplies
// the substrate-grounded pools; the tool layer (later) renders results through
// the same helpers — so "the assistant has range" is one mechanism, reused.
//
// Public API:
//   pickVaried(pool, key)   -> string   (random item, never the immediate repeat)
//   timeOfDay(date)         -> "morning" | "afternoon" | "evening" | "late"
//   compose(...parts)       -> string   (join non-empty, trimmed parts)

import { make as makeLog } from "./log.js";
const log = makeLog("phrasing");

// Remembers the last index shown per key so the same line never fires twice
// in a row. Keyed by a caller-supplied string (e.g. "opener", "resp_whats_hot")
// so unrelated pools don't share state.
const _lastIndex = new Map();

export function pickVaried(pool, key) {
  if (!Array.isArray(pool) || pool.length === 0) return "";
  if (pool.length === 1) return pool[0];
  const k = key || "_default";
  const last = _lastIndex.has(k) ? _lastIndex.get(k) : -1;
  let i = Math.floor(Math.random() * pool.length);
  if (i === last) i = (i + 1) % pool.length; // dodge the immediate repeat
  _lastIndex.set(k, i);
  return pool[i];
}

// Visitor's local hour buckets the greeting beat. Real wall-clock, not the
// synthetic substrate date — "morning"/"evening" should match when they look.
export function timeOfDay(date) {
  const h = (date || new Date()).getHours();
  if (h < 5) return "late";
  if (h < 12) return "morning";
  if (h < 17) return "afternoon";
  if (h < 22) return "evening";
  return "late";
}

// Join non-empty parts into one line, trimmed. compose("morning.", "", "x") -> "morning. x"
export function compose(...parts) {
  return parts
    .filter(Boolean)
    .map((s) => String(s).trim())
    .filter(Boolean)
    .join(" ");
}

log.boot("phrasing ready · pickVaried / timeOfDay / compose");
