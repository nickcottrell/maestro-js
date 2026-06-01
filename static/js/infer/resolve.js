// infer/resolve.js — continuity / coref resolution.
//
// The 0.5B can't rewrite follow-ups (probe-coref: 1/7, and it corrupted
// self-contained queries). A deterministic pronoun substitution beats it
// decisively (6/6 on the same cases) AND is gated on a pronoun being present,
// so it can NEVER touch a self-contained query. Dumb-by-design: the simplest
// thing is the most reliable thing.
//
// resolve("is it reversible?", "entropy") → { text: "is entropy reversible?", followup: true }
// resolve("what is photosynthesis?", "entropy") → { text: <unchanged>, followup: false }
//
// Scope: handles referential pronouns (it / its / that / this / they / them).
// Pronoun-LESS ellipsis ("and the downside?") has nothing to substitute — it
// passes through to chat (a known gap, deferred to a topic-append v2).

const PRONOUN = /\b(it|its|it's|that|this|them|they|their)\b/i;

export function isFollowup(text) {
  return PRONOUN.test(String(text || ""));
}

export function resolve(text, topic) {
  const q = String(text || "");
  if (!topic || !PRONOUN.test(q)) return { text: q, followup: false };
  let t = q;
  t = t.replace(/\bit's\b/gi, topic + " is");          // contraction → "topic is"
  t = t.replace(/\b(its|their)\b/gi, topic + "'s");     // possessive → "topic's"
  t = t.replace(/\b(it|that|this|them|they)\b/gi, topic); // subject/object → topic
  return { text: t, followup: true };
}

if (typeof window !== "undefined") window.InferResolve = { resolve, isFollowup };
