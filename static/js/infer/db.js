// infer/db.js — the data sinks.
//
// Virtual DB: a pure in-browser local cache (no real DB connector — the model
// records here, nothing leaves the page). The dormant CrystalDB connector slot
// lives in the legacy dual-runtime.js; this is the clean, staged version.
//
// Console MOCK: every write also emits a temporally-NEUTRAL log line to the
// console (state + tags + canonical, never "5s ago" — those go stale on
// re-read; per the temporally-neutral-descriptions policy).
//
// Records are append-style and capped. The flux capacitor (flux.js) retrieves
// over the recent window; the rolling summary (summary.js) consolidates since a
// timestamp. One store, two readers.

import { make as makeLog } from "../log.js";
const log = makeLog("vdb");

let CAP = 500;
let _seq = 0;
const store = []; // [{ id, kind, service, canonical, tags[], content, rating, ts }]

export function configure(opts = {}) {
  if (typeof opts.cap === "number") CAP = opts.cap;
}

// nowStamp is an absolute ms timestamp — storage is always absolute; only
// DISPLAY is temporally neutral. (Date.now is fine in the browser.)
function nowStamp() { return Date.now(); }

// write(rec) — append a record, emit the neutral console line, return it.
//   kind: "turn" | "summary"  · service: e.g. "chat" / a tool name
//   canonical: the softened query  · tags: retrieval index  · content: payload
export function write(rec) {
  const record = Object.assign(
    { id: ++_seq, kind: "turn", service: "chat", canonical: "", tags: [], content: "", rating: null, volatile: false },
    rec,
    { ts: rec && rec.ts ? rec.ts : nowStamp() }
  );
  store.push(record);
  while (store.length > CAP) store.shift();
  emitOne(record);
  return record;
}

// Temporally-neutral one-line emission for a single write.
function emitOne(r) {
  const tags = (r.tags || []).length ? " #" + r.tags.join(" #") : "";
  const rate = r.rating != null ? " · rated " + r.rating : "";
  const body = r.content ? " — " + String(r.content).slice(0, 80) : "";
  console.log(
    "%c[mock-db]%c " + r.kind + " · " + r.service + " · \"" + r.canonical + "\"" + rate + tags + body,
    "color:#7fd4ff;font-weight:700", "color:inherit"
  );
}

// Dump the whole virtual DB to the console, neutral. For a heartbeat snapshot.
export function emitSnapshot() {
  if (!store.length) return;
  console.groupCollapsed("%c[mock-db]%c virtual DB · " + store.length + " records", "color:#7fd4ff;font-weight:700", "color:inherit");
  for (const r of store) emitOne(r);
  console.groupEnd();
}

// Recent window — what the flux capacitor retrieves over.
export function recent(windowMs) {
  const cutoff = nowStamp() - (windowMs || 5 * 60 * 1000);
  return store.filter((r) => r.ts >= cutoff);
}

// Everything written after a timestamp — what the rolling summary consolidates.
export function since(ts) { return store.filter((r) => r.ts > ts); }

// Cache lookup by canonical key — the fast-path DB hit. Skips volatile records
// (live-substrate tool results that must never be served stale). Most recent wins.
export function lookup(canonical) {
  const c = String(canonical || "").trim().toLowerCase();
  for (let i = store.length - 1; i >= 0; i--) {
    const r = store[i];
    if (!r.volatile && r.canonical === c) return r;
  }
  return null;
}

export function all() { return store.slice(); }
export function count() { return store.length; }
export function clear() { store.length = 0; _seq = 0; }

// A structured snapshot for the monitor panel (temporally neutral; carries the
// absolute ts so the consumer can render however it likes).
export function snapshot(windowMs) {
  const cutoff = nowStamp() - (windowMs || 5 * 60 * 1000);
  return store.map((r) => ({
    id: r.id, kind: r.kind, service: r.service, canonical: r.canonical,
    tags: r.tags || [], rating: r.rating,
    content: String(r.content || "").slice(0, 100),
    state: r.ts >= cutoff ? "realtime" : "settled",
    ts: r.ts,
  }));
}

if (typeof window !== "undefined") {
  window.InferDB = { write, recent, since, all, count, clear, snapshot, emitSnapshot, configure };
}
