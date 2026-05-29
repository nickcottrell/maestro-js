// tokens.js — scale-model cue-mem port.
//
// Mirrors the real maestro/cue-mem schema from lib/tokens.py + lib/thermal.py.
// Field names match the live system. The JS is the spec-by-example: if a
// downstream consumer (drawer-chat, pipeline) reads a field that isn't here,
// the field name was wrong. Vocabulary lock per pin 2026-05-28 20:39.
//
// Storage: sessionStorage. Dies on tab close. Two keys:
//   maestro-js:tokens          → { token_id: token }
//   maestro-js:context-buffer  → ordered [token_id, ...]
//
// Decay: read-time exponential. current_temperature = base * 0.5^(age_h / half_life_h).
// Thermal bins: hot >= 66, warm 33..66, cool 10..33, cold < 10.
//
// Public API (FROZEN — see CONTRACTS Contract 2):
//   createToken({ label, value, type, tags, visibility, base_temp, half_life_hours, metadata })
//   getToken(token_id)
//   listTokens({ tag, min_temp, visibility })
//   heatToken(token_id, reason)
//   expireToken(token_id)
//   tempAtAge(base_temp, age_seconds, half_life_hours)
//   pushBuffer(token_id)
//   compactBufferIfFull()
//   bufferState()

import { make as makeLog } from "./log.js";
const log = makeLog("tokens");

const TOKENS_KEY = "maestro-js:tokens";
const BUFFER_KEY = "maestro-js:context-buffer";
const BUFFER_CAPACITY = 40;
const HEAT_ZONE_STUB = "/maestro-js";

// Standing tokens whose id is fixed by label, so the behavior store (this
// module) and the pinned-nav store (app.js tokenRegistry, seeded from
// substrate.youre_holding[]) address the exact same setting. Keyed by the
// substrate `label`; values are the substrate `token_id`.
const STABLE_IDS = {
  "slider:pirate": "ctx_slider_pirate",
  "talk_like_a_pirate": "ctx_slider_pirate",
  "concise_replies": "ctx_setting_concise",
  "custom_instructions": "ctx_setting_instructions",
};

log.boot("scale-model port loaded · sessionStorage · capacity " + BUFFER_CAPACITY);

const THERMAL_BINS = {
  hot: 66,
  warm: 33,
  cool: 10,
};

const HEAT_SOURCES = {
  explicit_reference: 20,
  query_match: 10,
  token_read: 5,
  modifier_active: 12,
};

// ---------- storage helpers ----------

function loadMap() {
  try {
    const raw = sessionStorage.getItem(TOKENS_KEY);
    if (!raw) return {};
    return JSON.parse(raw);
  } catch (e) {
    console.warn("[tokens] failed to load token map", e);
    return {};
  }
}

function saveMap(map) {
  try {
    sessionStorage.setItem(TOKENS_KEY, JSON.stringify(map));
  } catch (e) {
    console.warn("[tokens] failed to save token map", e);
  }
}

function loadBuffer() {
  try {
    const raw = sessionStorage.getItem(BUFFER_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function saveBuffer(buf) {
  try {
    sessionStorage.setItem(BUFFER_KEY, JSON.stringify(buf));
  } catch (e) {
    console.warn("[tokens] failed to save buffer", e);
  }
}

// ---------- id + decay ----------

function safeLabel(label) {
  return String(label || "anon").replace(/[^A-Za-z0-9_]/g, "_").slice(0, 64);
}

function makeTokenId(label) {
  return "ctx_" + safeLabel(label) + "_" + Date.now();
}

export function tempAtAge(base_temp, age_seconds, half_life_hours) {
  if (!isFinite(base_temp) || base_temp <= 0) return 0;
  if (!isFinite(half_life_hours) || half_life_hours <= 0) return 0;
  if (!isFinite(age_seconds) || age_seconds < 0) age_seconds = 0;
  const ageHours = age_seconds / 3600;
  const decay = Math.pow(0.5, ageHours / half_life_hours);
  return Math.max(0, Math.min(100, base_temp * decay));
}

function thermalStatusFor(temp) {
  if (temp >= THERMAL_BINS.hot) return "hot";
  if (temp >= THERMAL_BINS.warm) return "warm";
  if (temp >= THERMAL_BINS.cool) return "cool";
  return "cold";
}

function hydrate(token) {
  // Pure: stamp current_temperature + thermal_status from anchor + decay.
  if (!token) return token;
  const anchor = token.created_at;
  let ageSeconds = 0;
  try {
    const created = Date.parse(anchor);
    if (isFinite(created)) {
      ageSeconds = Math.max(0, (Date.now() - created) / 1000);
    }
  } catch (e) {
    ageSeconds = 0;
  }
  const t = tempAtAge(
    token.base_temp,
    ageSeconds,
    token.half_life_hours
  );
  return Object.assign({}, token, {
    current_temperature: t,
    thermal_status: thermalStatusFor(t),
  });
}

// ---------- public API ----------

export function createToken({
  label,
  value,
  type = "text",
  tags = [],
  visibility = "shared",
  base_temp = 60,
  half_life_hours = 6,
  metadata = {},
} = {}) {
  if (!label) {
    throw new Error("[tokens] createToken requires a label");
  }
  const map = loadMap();

  // Deterministic-ID exception: a small set of standing tokens reuse a stable
  // id so subsequent writes (slider input, setting edits, re-seeds) overwrite
  // and reheat the same token rather than spawning duplicates. These ids are
  // shared with the pinned-nav store (app.js tokenRegistry) so both surfaces
  // address the same setting. Matches CONTRACTS Contract 2 + drawer wiring.
  let token_id;
  if (STABLE_IDS[label]) {
    token_id = STABLE_IDS[label];
  } else {
    token_id = makeTokenId(label);
  }

  const now = new Date().toISOString();
  const token = {
    token_id: token_id,
    type: type,
    label: label,
    value: value,
    temperature: base_temp,
    base_temp: base_temp,
    half_life_hours: half_life_hours,
    visibility: visibility,
    heat_zone: HEAT_ZONE_STUB,
    tags: Array.isArray(tags) ? tags.slice() : [],
    created_at: now,
    status: "active",
    metadata: metadata || {},
  };

  map[token_id] = token;
  saveMap(map);
  log.info("createToken", { token_id, label, base_temp, half_life_hours, visibility, tags: token.tags });
  return hydrate(token);
}

export function getToken(token_id) {
  if (!token_id) return null;
  const map = loadMap();
  const t = map[token_id];
  if (!t) return null;
  return hydrate(t);
}

export function listTokens({ tag, min_temp, visibility } = {}) {
  const map = loadMap();
  const out = [];
  for (const id in map) {
    const raw = map[id];
    if (raw.status !== "active") continue;
    if (visibility && raw.visibility !== visibility) continue;
    if (tag && !(raw.tags || []).includes(tag)) continue;
    const h = hydrate(raw);
    if (typeof min_temp === "number" && h.current_temperature < min_temp) continue;
    out.push(h);
  }
  out.sort((a, b) => b.current_temperature - a.current_temperature);
  return out;
}

export function heatToken(token_id, reason = "explicit_reference") {
  // Heat is applied by "resetting" the anchor — we shift created_at forward
  // by an amount that raises current_temperature by the configured heat boost.
  // This mirrors the read-time semantics in the live thermal module without
  // mutating base_temp.
  const map = loadMap();
  const raw = map[token_id];
  if (!raw) return null;
  const boost = HEAT_SOURCES[reason] != null ? HEAT_SOURCES[reason] : 5;
  const current = hydrate(raw).current_temperature;
  const target = Math.min(raw.base_temp, current + boost);
  // Solve for new "age" that yields the target temperature.
  // t = base * 0.5^(age_h / hl)  →  age_h = hl * log2(base / t)
  let newAgeHours = 0;
  if (target > 0 && raw.base_temp > 0 && raw.half_life_hours > 0) {
    newAgeHours = Math.max(
      0,
      raw.half_life_hours * Math.log2(raw.base_temp / target)
    );
  }
  const newCreatedMs = Date.now() - newAgeHours * 3600 * 1000;
  raw.created_at = new Date(newCreatedMs).toISOString();
  map[token_id] = raw;
  saveMap(map);
  log.info("heatToken", { token_id, reason, current: current.toFixed(1), target: target.toFixed(1) });
  return hydrate(raw);
}

export function expireToken(token_id) {
  const map = loadMap();
  const raw = map[token_id];
  if (!raw) return null;
  raw.status = "expired";
  map[token_id] = raw;
  saveMap(map);
  log.info("expireToken", { token_id });
  return raw.status;
}

// ---------- context buffer ----------

export function pushBuffer(token_id) {
  if (!token_id) return;
  const buf = loadBuffer();
  // Dedup: if it's already in the buffer, move it to the end (LRU bump).
  const existing = buf.indexOf(token_id);
  if (existing !== -1) buf.splice(existing, 1);
  buf.push(token_id);
  saveBuffer(buf);
  compactBufferIfFull();
}

export function compactBufferIfFull() {
  const buf = loadBuffer();
  if (buf.length < BUFFER_CAPACITY) return null;

  // Hydrate everything currently in the buffer + sort by temperature ascending.
  const hydrated = buf
    .map((id) => getToken(id))
    .filter((t) => t && t.status === "active");

  // Identify cool/cold half — the dropouts. Bottom 50% of those we compact.
  hydrated.sort((a, b) => a.current_temperature - b.current_temperature);
  const coldCount = hydrated.filter(
    (t) => t.thermal_status === "cool" || t.thermal_status === "cold"
  ).length;
  if (coldCount === 0) return null; // nothing cold enough to compact

  // Bottom 50% of the cold/cool slice.
  const toCompactCount = Math.max(1, Math.floor(coldCount / 2));
  const victims = hydrated.slice(0, toCompactCount);

  // Build summary value: concatenate labels + truncated values.
  const summaryLines = victims.map((t) => {
    const v =
      typeof t.value === "string"
        ? t.value
        : JSON.stringify(t.value);
    const trimmed = (v || "").toString().slice(0, 120);
    return "- " + t.label + ": " + trimmed;
  });
  const summaryValue =
    "Compacted " + victims.length + " cool tokens:\n" + summaryLines.join("\n");

  // Mint the summary token. Label format keeps the unix-ms suffix per spec.
  const summaryLabel = "ctx_buffer_summary_" + Date.now();
  const summaryToken = createToken({
    label: summaryLabel,
    value: summaryValue,
    type: "document",
    tags: ["buffer_summary", "compaction"],
    visibility: "shared",
    base_temp: 50,
    half_life_hours: 12,
    metadata: {
      compacted_from: victims.map((v) => v.token_id),
      compacted_at: new Date().toISOString(),
    },
  });

  // Expire the originals and remove them from the buffer; add summary in their place.
  const victimIds = new Set(victims.map((v) => v.token_id));
  for (const id of victimIds) expireToken(id);
  const newBuf = buf.filter((id) => !victimIds.has(id));
  newBuf.push(summaryToken.token_id);
  saveBuffer(newBuf);

  log.beat("buffer compaction · " + victims.length + " cool tokens → " + summaryToken.token_id);
  return summaryToken;
}

export function bufferState() {
  const buf = loadBuffer();
  const hydrated = buf.map((id) => getToken(id)).filter(Boolean);
  hydrated.sort((a, b) => b.current_temperature - a.current_temperature);
  return {
    count: hydrated.length,
    capacity: BUFFER_CAPACITY,
    hottest: hydrated[0] || null,
    coldest: hydrated[hydrated.length - 1] || null,
  };
}

// Expose a small global namespace so non-module call sites (the lifted app.js,
// debug console) can reach the API without ESM gymnastics. The frozen export
// names stay the source of truth.
if (typeof window !== "undefined") {
  window.SpectraTokens = {
    createToken,
    getToken,
    listTokens,
    heatToken,
    expireToken,
    tempAtAge,
    pushBuffer,
    compactBufferIfFull,
    bufferState,
  };
}
