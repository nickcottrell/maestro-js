# Scripted Fallback

**Derives from:** `statutes/local-only-persistence.md` (via the compute-cap stack in `CONTRACTS.md`).
**Status:** Procedural regulation.

---

## Trigger

Any one of the three compute caps (enumerated in `CONTRACTS.md` §"Compute caps") trips:

1. **Session timer** — 5 minutes elapsed from the first message.
2. **Per-session chat cap** — 10 user messages sent in the current tab.
3. **Global daily ceiling** — counter in `localStorage` exceeds the day's budget.

When any cap fires, the chassis enters scripted mode for the remainder of the
current scope (session or day, depending on which cap tripped).

## Behavior in scripted mode

1. **Announce.** The model-state slot updates to `pretending`. This is the
   honest declaration. Not "thinking," not "loading" — *pretending*. The
   surface tells the truth about what it is doing.
2. **Serve from corpus.** Each incoming user message is matched against
   `src/scripted-fallback.json`. The match is intentionally dumb (see
   `doctrines/dumb-by-design.md`) — keyword lookup or sequence position,
   not semantic similarity.
3. **Preserve the rest of the chassis.** Pipeline, tokens, slider, presence
   — all keep working. Only the chat surface degrades. The demo remains a
   complete experience.

## Why this is regulation, not graceful failure

Calling it "fallback" understates what it is. The scripted corpus is a
*designed* alternate path. It exists so the demo always has somewhere to go
when compute runs out. The doctrine `dumb-by-design` says the simplest
solution is the most durable; the scripted corpus is the simplest
conversation that still demonstrates the chassis.

## What "pretending" means in the surface copy

The model-state literal is `pretending`. The chat surface may surface a
one-time disclosure to the user when the transition fires (e.g. a system
message saying "running on scripted corpus now — cap reached"). The
disclosure is owned by `chat.js`; this regulation only requires that the
transition is **announced**, not silent.

## What scripted mode is **not** allowed to do

- It is not allowed to pretend it is still the live model.
- It is not allowed to invent novel content that wasn't authored into the
  corpus.
- It is not allowed to hide the cap trip from the user.

---

**Established:** 2026-05-28
