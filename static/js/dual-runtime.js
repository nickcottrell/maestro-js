// dual-runtime.js — two-model crystallization runtime (hypothesis rig).
//
// THE HYPOTHESIS (Nick, 2026-05-31):
//   Two models working together at what each is good at yields enough
//   efficiency that MOST queries can be served from a simple DB in realtime.
//   Writes to the DB happen at intervals, AFTER multiple internal revision
//   cycles, and ALWAYS outside a ~5-minute "realtime" buffer. Inside the
//   buffer, state is virtualized between the two models — not yet on disk.
//
// THREE ZONES (this module):
//   1. CrystalDB   — durable settled store (IndexedDB). Read = realtime, zero
//                    inference. This is "the simple DB."
//   2. RealtimeBuffer — in-memory working set, windowed (WINDOW_MS). State here
//                    is virtualized: held/negotiated by the two models, not yet
//                    committed. Re-reads within the window cost no new inference.
//   3. Revision    — 0.5B drafts, 1.5B revises, N cycles. The big model ONLY
//                    runs on the settling path — never on the read path.
//
// READ PATH (query): DB-first → buffer-virtualized → cold 0.5B serve.
// SETTLE PATH (ticks): reviseTick() runs the cascade; flushTick() commits any
// entry that has aged past WINDOW_MS AND survived >= MIN_CYCLES revisions.
//
// THE FALSIFIABLE TRIPLE (metrics):
//   dbHits/queries        — should CLIMB as the DB warms (the whole claim)
//   bufferHits/queries    — virtualized serves, also inference-free
//   largeInvocations/query — should stay FLAT and LOW (big model off read path)
// If dbHits/queries doesn't climb, the hypothesis is wrong and the ledger says so.
//
// Built on the existing chassis precedents: tokens.js (thermal windowed buffer +
// compaction-to-summary) and takes.js (immutable committed snapshots). This
// module is the connective tissue those two primitives were missing.

import { make as makeLog } from "./log.js";
const log = makeLog("dual-rt");

// ---------- tunables (the lab exposes these as knobs) ----------

const DEFAULTS = {
  WINDOW_MS: 5 * 60 * 1000, // the realtime buffer horizon; nothing commits younger than this
  MIN_CYCLES: 2,            // "multiple internal revision cycles" before a record may settle
  REVISE_BATCH: 3,          // entries revised per reviseTick (keeps the big model batched)
};

// ---------- MockDB: the demo's stand-in for a real DB connector ----------
//
// Per Nick 2026-05-31: we are NOT wiring a real DB for the demo. This is a pure
// in-browser JS cache (in-memory Map) — the model records into it, it stays in
// the page, nothing leaves. The real DB connector would drop in here behind the
// same get/put interface (see CrystalDB below for the IndexedDB version, kept as
// the connector slot but unused in the demo). Methods are awaitable but sync.
// A record is { key, value, cycles, settled_at }.
class MockDB {
  constructor(name) { this.name = name || "mock"; this.map = new Map(); }
  get(key) { return this.map.get(key) || null; }
  put(record) { this.map.set(record.key, record); return record; }
  count() { return this.map.size; }
  clear() { this.map.clear(); return true; }
  all() { return [...this.map.values()]; }
}

// ---------- CrystalDB: the real-connector slot (IndexedDB) — UNUSED in demo ----------
//
// Kept as the shape a durable store would take. The demo runs on MockDB above.
// A record is { key, value, cycles, settled_at }.
class CrystalDB {
  constructor(dbName = "maestro-js:crystal", store = "records") {
    this.dbName = dbName;
    this.store = store;
    this._db = null;
  }

  _open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(this.store)) {
          db.createObjectStore(this.store, { keyPath: "key" });
        }
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  }

  async get(key) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, "readonly");
      const req = tx.objectStore(this.store).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async put(record) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, "readwrite");
      tx.objectStore(this.store).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  }

  async count() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, "readonly");
      const req = tx.objectStore(this.store).count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async clear() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.store, "readwrite");
      tx.objectStore(this.store).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }
}

// ---------- prompt shaping (small drafts, large revises) ----------

function draftMessages(key) {
  return [
    { role: "system", content: "You are a fast assistant. Answer the question in ONE concise, factual sentence. No preamble." },
    { role: "user", content: key },
  ];
}

function reviseMessages(key, draft) {
  return [
    { role: "system", content: "You are a careful reviser. Improve the draft answer for accuracy and concision. If the draft is wrong or vague, correct it. Return ONLY the improved answer, one or two sentences, no preamble." },
    { role: "user", content: "Question: " + key + "\nDraft answer: " + draft },
  ];
}

// ---------- the runtime ----------

export class DualRuntime {
  // small, large: handles from webllm-loader.loadInstance() (each has generate()).
  constructor({ small, large, db, config } = {}) {
    this.small = small;
    // large is optional: until a real reviser is loaded, the cascade degenerates
    // to the small model doing both roles (still crystallizes, just single-model).
    this.large = large || small;
    this.largeReady = Boolean(large && !large.scriptedOnly && large !== small);
    this.db = db || new MockDB();
    this.cfg = Object.assign({}, DEFAULTS, config || {});
    // buffer entry: { key, draft, revised, born, lastTouch, cycles, settled }
    this.buffer = new Map();
    this.metrics = {
      queries: 0,
      dbHits: 0,        // served from CrystalDB — realtime, zero inference
      bufferHits: 0,    // served from a virtualized buffer entry — zero new inference
      coldServes: 0,    // had to invoke the small model on the read path
      smallInvocations: 0,
      largeInvocations: 0,
      commits: 0,       // records crystallized into the DB
      reviseCycles: 0,
    };
    this._timers = [];
  }

  now() { return Date.now(); }

  normalize(key) { return String(key || "").trim().toLowerCase(); }

  // READ PATH. DB-first; then buffer-virtualized; then a cold 0.5B serve.
  async query(rawKey) {
    const key = this.normalize(rawKey);
    if (!key) return { value: "", via: "empty", realtime: true };
    this.metrics.queries++;

    // 1. The dumb-fast path: settled record in the DB.
    const rec = await this.db.get(key);
    if (rec) {
      this.metrics.dbHits++;
      return { value: rec.value, via: "db", realtime: true, cycles: rec.cycles };
    }

    // 2. Virtualized read: the buffer already holds a draft/revised value the
    //    models negotiated. Serving it costs NO new inference.
    let entry = this.buffer.get(key);
    if (entry && (entry.revised || entry.draft)) {
      entry.lastTouch = this.now();
      this.metrics.bufferHits++;
      return {
        value: entry.revised || entry.draft,
        via: entry.revised ? "buffer-revised" : "buffer-draft",
        realtime: false,
        cycles: entry.cycles,
      };
    }

    // 3. Cold serve: nothing cached anywhere. Spend the SMALL model only.
    if (!entry) {
      entry = { key, draft: "", revised: "", born: this.now(), lastTouch: this.now(), cycles: 0, settled: false };
      this.buffer.set(key, entry);
    }
    const draft = await this._small(draftMessages(key), { temperature: 0.3, max_tokens: 80 });
    entry.draft = draft;
    entry.lastTouch = this.now();
    this.metrics.coldServes++;
    return { value: draft, via: "small-cold", realtime: false, cycles: 0 };
  }

  async _small(messages, opts) {
    this.metrics.smallInvocations++;
    return (await this.small.generate(messages, opts) || "").trim();
  }

  async _large(messages, opts) {
    // Count as a large invocation only when a real reviser is resident; the
    // degenerate small-as-large fallback counts as a small invocation so the
    // "large calls / query" metric stays honest.
    if (this.largeReady) {
      this.metrics.largeInvocations++;
      return (await this.large.generate(messages, opts) || "").trim();
    }
    this.metrics.smallInvocations++;
    return (await this.small.generate(messages, opts) || "").trim();
  }

  // Swap in a real reviser once it has finished loading in the background.
  setLarge(handle) {
    if (handle && !handle.scriptedOnly) {
      this.large = handle;
      this.largeReady = true;
    }
  }

  // ---------- live-chat sidecar (the fold-in) ----------
  //
  // lookup(): DB-only peek for the converse short-circuit. A hit means the chat
  // can answer in realtime with zero inference. Counts toward the ledger so the
  // Inference panel reflects real conversation traffic.
  async lookup(rawKey) {
    const key = this.normalize(rawKey);
    if (!key) return null;
    this.metrics.queries++;
    const rec = await this.db.get(key);
    if (rec) { this.metrics.dbHits++; return rec; }
    return null;
  }

  // observe(): the chat just produced a real answer the slow way. Seed/refresh
  // the buffer entry with it so the reviser refines the REAL answer and the
  // commit gate crystallizes it for next time.
  observe(rawKey, answer) {
    const key = this.normalize(rawKey);
    if (!key) return;
    this.metrics.coldServes++;
    let entry = this.buffer.get(key);
    if (!entry) {
      entry = { key, draft: "", revised: "", born: this.now(), lastTouch: this.now(), cycles: 0, settled: false };
      this.buffer.set(key, entry);
    }
    if (answer) entry.draft = answer;
    entry.lastTouch = this.now();
  }

  // SETTLE PATH part 1: revise unsettled buffer entries with the cascade.
  // 0.5B ensures a draft exists; 1.5B revises it. Batched so the big model
  // never stampedes. Oldest-first so entries march toward the commit gate.
  async reviseTick() {
    const pending = [...this.buffer.values()]
      .filter((e) => !e.settled)
      .sort((a, b) => a.born - b.born)
      .slice(0, this.cfg.REVISE_BATCH);

    for (const entry of pending) {
      if (!entry.draft) {
        entry.draft = await this._small(draftMessages(entry.key), { temperature: 0.3, max_tokens: 80 });
      }
      const base = entry.revised || entry.draft;
      const revised = await this._large(reviseMessages(entry.key, base), { temperature: 0.2, max_tokens: 120 });
      if (revised) entry.revised = revised;
      entry.cycles++;
      entry.lastTouch = this.now();
      this.metrics.reviseCycles++;
    }
    return pending.length;
  }

  // SETTLE PATH part 2: the commit gate. An entry crystallizes into the DB only
  // when it has aged past the buffer window AND survived MIN_CYCLES revisions.
  async flushTick() {
    const now = this.now();
    let committed = 0;
    for (const [key, entry] of this.buffer) {
      if (entry.settled) continue;
      const aged = (now - entry.born) >= this.cfg.WINDOW_MS;
      const ripe = entry.cycles >= this.cfg.MIN_CYCLES;
      if (aged && ripe && (entry.revised || entry.draft)) {
        await this.db.put({
          key,
          value: entry.revised || entry.draft,
          cycles: entry.cycles,
          settled_at: now,
        });
        entry.settled = true;
        this.buffer.delete(key);
        this.metrics.commits++;
        committed++;
        log.beat("crystallized · \"" + key + "\" · " + entry.cycles + " cycles");
      }
    }
    return committed;
  }

  // Convenience: run both settle ticks on a cadence. Returns a stop fn.
  startTicks({ reviseMs = 1500, flushMs = 2000 } = {}) {
    const t1 = setInterval(() => { this.reviseTick().catch((e) => log.error("reviseTick", e)); }, reviseMs);
    const t2 = setInterval(() => { this.flushTick().catch((e) => log.error("flushTick", e)); }, flushMs);
    this._timers.push(t1, t2);
    log.info("settle ticks started · revise " + reviseMs + "ms · flush " + flushMs + "ms");
    return () => this.stopTicks();
  }

  stopTicks() {
    this._timers.forEach((t) => clearInterval(t));
    this._timers = [];
  }

  // Snapshot for the dashboard. Derives the falsifiable ratios.
  snapshot() {
    const m = this.metrics;
    const q = m.queries || 1;
    return {
      ...m,
      bufferSize: this.buffer.size,
      dbHitRate: m.dbHits / q,
      bufferHitRate: m.bufferHits / q,
      inferenceFreeRate: (m.dbHits + m.bufferHits) / q,
      largePerQuery: m.largeInvocations / q,
      smallPerQuery: m.smallInvocations / q,
    };
  }

  // The models' realtime context: the live buffer, the virtualized state the
  // two models hold before anything crystallizes. This is the second surface —
  // a window into the ~5-min zone. Oldest-first (closest to the commit gate).
  bufferView() {
    const now = this.now();
    return [...this.buffer.values()]
      .filter((e) => !e.settled)
      .map((e) => {
        const aged = (now - e.born) >= this.cfg.WINDOW_MS;
        const ripe = e.cycles >= this.cfg.MIN_CYCLES;
        let phase;
        if (aged && ripe) phase = "ready";       // will crystallize on next flush
        else if (e.revised) phase = "revised";    // 1.5B has weighed in
        else if (e.draft) phase = "drafted";      // 0.5B has, 1.5B hasn't
        else phase = "fresh";
        return {
          key: e.key,
          draft: e.draft,
          revised: e.revised,
          cycles: e.cycles,
          ageMs: now - e.born,
          windowMs: this.cfg.WINDOW_MS,
          aged, ripe, phase,
        };
      })
      .sort((a, b) => b.ageMs - a.ageMs);
  }

  async dbCount() { return this.db.count(); }
  async reset() {
    this.stopTicks();
    this.buffer.clear();
    await this.db.clear();
    for (const k in this.metrics) this.metrics[k] = 0;
  }
}

// ---------- ServiceStreams: a fleet of per-service crystallization streams ----------
//
// Each SERVICE is a tool (MCP-shaped, addressed by name) that maintains its OWN
// stream — its own buffer, its own DB namespace, its own revision. The query
// front door softens variance into {canonical, service} and hands the canonical
// query to that service's stream. Knowledge services serve DB-first on the
// canonical key (so paraphrases collapse to one hit). Volatile services (live
// substrate reads) keep a visible stream but never serve stale from the DB.
export class ServiceStreams {
  constructor({ small, large, config } = {}) {
    this.small = small;
    this.large = large || small;
    this.largeReady = Boolean(large && !large.scriptedOnly && large !== small);
    this.cfg = config || {};
    this.streams = new Map();   // serviceName -> DualRuntime
    this.volatile = new Set();  // services that never serve stale (fresh substrate)
    this._timers = [];
  }

  markVolatile(name) { this.volatile.add(name); return this; }

  stream(name) {
    if (!this.streams.has(name)) {
      this.streams.set(name, new DualRuntime({
        small: this.small,
        large: this.largeReady ? this.large : null,
        db: new MockDB("maestro-js:crystal:" + name),
        config: this.cfg,
      }));
    }
    return this.streams.get(name);
  }

  setLarge(handle) {
    if (!handle || handle.scriptedOnly) return;
    this.large = handle;
    this.largeReady = true;
    for (const rt of this.streams.values()) rt.setLarge(handle);
  }

  // DB-first lookup on the canonical key. Volatile services count the query but
  // never serve stale — the caller always runs them fresh.
  async lookup(service, canonical) {
    const rt = this.stream(service);
    if (this.volatile.has(service)) { rt.metrics.queries++; return null; }
    return rt.lookup(canonical);
  }

  // Seed a service's stream with a real answer so it crystallizes. No-op for
  // volatile services — their truth is the live substrate, not a cache.
  observe(service, canonical, answer) {
    if (this.volatile.has(service)) return;
    this.stream(service).observe(canonical, answer);
  }

  startTicks({ reviseMs = 4000, flushMs = 5000 } = {}) {
    const t1 = setInterval(() => { for (const rt of this.streams.values()) rt.reviseTick().catch(() => {}); }, reviseMs);
    const t2 = setInterval(() => { for (const rt of this.streams.values()) rt.flushTick().catch(() => {}); }, flushMs);
    this._timers.push(t1, t2);
  }
  stopTicks() { this._timers.forEach((t) => clearInterval(t)); this._timers = []; }

  // Aggregate dashboard across the fleet + a per-service breakdown.
  snapshot() {
    const agg = { queries: 0, dbHits: 0, bufferHits: 0, coldServes: 0, commits: 0, smallInvocations: 0, largeInvocations: 0, reviseCycles: 0, bufferSize: 0 };
    const services = [];
    for (const [name, rt] of this.streams) {
      const s = rt.snapshot();
      services.push({ name, volatile: this.volatile.has(name), queries: s.queries, dbHits: s.dbHits, commits: s.commits, bufferSize: s.bufferSize });
      agg.queries += s.queries; agg.dbHits += s.dbHits; agg.bufferHits += s.bufferHits;
      agg.coldServes += s.coldServes; agg.commits += s.commits;
      agg.smallInvocations += s.smallInvocations; agg.largeInvocations += s.largeInvocations;
      agg.reviseCycles += s.reviseCycles; agg.bufferSize += s.bufferSize;
    }
    const q = agg.queries || 1;
    agg.dbHitRate = agg.dbHits / q;
    agg.inferenceFreeRate = (agg.dbHits + agg.bufferHits) / q;
    agg.largePerQuery = agg.largeInvocations / q;
    agg.smallPerQuery = agg.smallInvocations / q;
    return { agg, services };
  }

  // Every service's live context, each row tagged with its service.
  bufferView() {
    const rows = [];
    for (const [name, rt] of this.streams) {
      for (const r of rt.bufferView()) rows.push(Object.assign({ service: name }, r));
    }
    return rows.sort((a, b) => b.ageMs - a.ageMs);
  }

  // The mock-DB log: everything living in the local cache right now — the
  // realtime buffer (still virtualized between the models) plus committed
  // records — per service. Emitted to the console each heartbeat. No real DB.
  dbLog() {
    const items = [];
    for (const [name, rt] of this.streams) {
      for (const e of rt.buffer.values()) {
        if (e.settled) continue;
        items.push({ service: name, state: "realtime", key: e.key, cycles: e.cycles, value: (e.revised || e.draft || "").slice(0, 80) });
      }
      for (const rec of rt.db.all()) {
        items.push({ service: name, state: "committed", key: rec.key, cycles: rec.cycles, value: (rec.value || "").slice(0, 80) });
      }
    }
    return items;
  }
}

export { CrystalDB };
