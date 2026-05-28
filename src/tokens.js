// tokens.js — JS port of the cue-mem thermal token primitive.
// OWNER: Ninja B. API surface is FROZEN per CONTRACTS.md §3.
// This file is currently a stubs-only module. Ninja B fills in the bodies.

const STORAGE_KEY = "spectra-demo:tokens";

function _load() {
  // STUB
  try { return JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || {}; }
  catch { return {}; }
}

function _save(store) {
  // STUB
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
}

export function tempAtAge(baseTemp, ageMinutes, halfLifeMinutes) {
  // STUB — replace with real curve.
  return Math.max(0, baseTemp * Math.pow(0.5, ageMinutes / halfLifeMinutes));
}

export function createToken({ label, value, tags = [], baseTemp = 60, halfLifeMinutes = 6 }) {
  // STUB
  const id = `t_${Date.now()}_${Math.floor(Math.random() * 1e6).toString(36)}`;
  const token = { id, label, value, tags, baseTemp, halfLifeMinutes, createdAt: Date.now() };
  const store = _load();
  store[id] = token;
  _save(store);
  return token;
}

export function getToken(id) {
  // STUB
  const store = _load();
  const t = store[id];
  if (!t) return null;
  const ageMinutes = (Date.now() - t.createdAt) / 60000;
  return { ...t, currentTemp: tempAtAge(t.baseTemp, ageMinutes, t.halfLifeMinutes) };
}

export function listTokens({ tag, minTemp } = {}) {
  // STUB
  const store = _load();
  let out = Object.values(store).map(t => {
    const ageMinutes = (Date.now() - t.createdAt) / 60000;
    return { ...t, currentTemp: tempAtAge(t.baseTemp, ageMinutes, t.halfLifeMinutes) };
  });
  if (tag) out = out.filter(t => t.tags.includes(tag));
  if (typeof minTemp === "number") out = out.filter(t => t.currentTemp >= minTemp);
  return out;
}

export function heatToken(id, reason = "explicit_reference") {
  // STUB
  const store = _load();
  const t = store[id];
  if (!t) return null;
  t.createdAt = Date.now();
  _save(store);
  return t;
}
