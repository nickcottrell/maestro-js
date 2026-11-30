// infer/token-schema.js — THE CONTRACT.
//
// One shape for every token the pool produces. Both sides conform: the browser
// mints to it, the Jeff-side tokenizer validates against it. Rules baked in:
//   - kind is ALWAYS "summary" — zero transcript, by construction.
//   - content is ALREADY redacted when it reaches here; the hash certifies the
//     scrubbed text, so nothing upstream of the hash is trusted or kept.
//   - two tiers on one shape: virtual (hot, browser) and baked (durable, card).

export const SCHEMA_VERSION = 1;
const TIERS = new Set(["virtual", "baked"]);
const DEFAULT_TTL = { virtual: 300, baked: 172800 }; // 5 min hot · 2 days baked

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return "sha256:" + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function iso(ms) { return new Date(ms).toISOString().replace(/\.\d+Z$/, "Z"); }

// Mint a well-formed summary token. `content` MUST be the redacted summary.
export async function mintToken({ tier = "virtual", content, tags = [], ttl_seconds,
    session = "", source = "t0-browser", sensitivity = "low" } = {}) {
  content = String(content || "").trim();
  const now = Date.now();
  const ttl = ttl_seconds || DEFAULT_TTL[tier] || DEFAULT_TTL.virtual;
  return {
    v: SCHEMA_VERSION,
    kind: "summary",                 // ALWAYS — zero transcript
    tier: TIERS.has(tier) ? tier : "virtual",
    content: content,
    content_hash: await sha256(content),
    tags: Array.isArray(tags) ? tags.slice() : [],
    sensitivity: sensitivity,        // the export dial
    ttl_seconds: ttl,
    minted_at: iso(now),
    expires_at: iso(now + ttl * 1000),
    source: source,
    session: session,
  };
}

// Conform-check. Returns { ok, errors }. The tokenizer runs this before baking.
export function validate(tok) {
  const e = [];
  if (!tok || typeof tok !== "object") return { ok: false, errors: ["not an object"] };
  if (tok.v !== SCHEMA_VERSION) e.push("bad v");
  if (tok.kind !== "summary") e.push("kind must be 'summary' (zero transcript)");
  if (!TIERS.has(tok.tier)) e.push("bad tier");
  if (!tok.content || typeof tok.content !== "string") e.push("empty content");
  if (!/^sha256:[0-9a-f]{64}$/.test(tok.content_hash || "")) e.push("bad content_hash");
  if (!Array.isArray(tok.tags)) e.push("tags must be an array");
  if (typeof tok.ttl_seconds !== "number") e.push("bad ttl_seconds");
  return { ok: e.length === 0, errors: e };
}

if (typeof window !== "undefined") window.TokenSchema = { mintToken, validate, SCHEMA_VERSION };
