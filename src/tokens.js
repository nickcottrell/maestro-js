// tokens.js — JS port of the cue-mem thermal token primitive.
// OWNER: Ninja B. API surface is FROZEN per CONTRACTS.md §3.
//
// Storage: sessionStorage under "spectra-demo:tokens".
// Decay: read-time only. No background timers.
// Curve: temp = baseTemp * 0.5 ** (ageMinutes / halfLifeMinutes), floored at 0.

const STORAGE_KEY = "spectra-demo:tokens";

function _load() {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function _save(store) {
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

function _hydrate(t) {
  const ageMinutes = (Date.now() - t.createdAt) / 60000;
  return { ...t, currentTemp: tempAtAge(t.baseTemp, ageMinutes, t.halfLifeMinutes) };
}

// Stable-id convention: any label starting with "slider:" or "field:" uses the
// label itself as the id, so repeated writes overwrite/heat rather than spawn
// duplicates. Other tokens get a unique generated id.
function _idFor(label) {
  if (typeof label === "string" && (label.startsWith("slider:") || label.startsWith("field:"))) {
    return label;
  }
  return "t_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 1e6).toString(36);
}

export function tempAtAge(baseTemp, ageMinutes, halfLifeMinutes) {
  if (!isFinite(ageMinutes) || ageMinutes < 0) ageMinutes = 0;
  if (!halfLifeMinutes || halfLifeMinutes <= 0) return baseTemp;
  const t = baseTemp * Math.pow(0.5, ageMinutes / halfLifeMinutes);
  return t > 0 ? t : 0;
}

export function createToken({ label, value, tags = [], baseTemp = 60, halfLifeMinutes = 6 }) {
  const store = _load();
  const id = _idFor(label);
  const token = {
    id,
    label,
    value,
    tags: Array.isArray(tags) ? tags.slice() : [],
    baseTemp,
    halfLifeMinutes,
    createdAt: Date.now()
  };
  store[id] = token;
  _save(store);
  return token;
}

export function getToken(id) {
  const store = _load();
  const t = store[id];
  if (!t) return null;
  return _hydrate(t);
}

export function listTokens({ tag, minTemp } = {}) {
  const store = _load();
  let out = Object.values(store).map(_hydrate);
  if (tag) out = out.filter(t => t.tags.includes(tag));
  if (typeof minTemp === "number") out = out.filter(t => t.currentTemp >= minTemp);
  // Hottest first — useful for consumers.
  out.sort((a, b) => b.currentTemp - a.currentTemp);
  return out;
}

export function heatToken(id, reason = "explicit_reference") {
  const store = _load();
  const t = store[id];
  if (!t) return null;
  // Heat = reset age so currentTemp returns to baseTemp on next read.
  t.createdAt = Date.now();
  t.lastHeatReason = reason;
  _save(store);
  return _hydrate(t);
}
