# Data Sensitivity (demo scope)

**Derives from:** `constitutional-foundation.md` (Amendment IV — unreasonable search).
**Status:** Always-on doctrine. Demo-scoped.

---

## Principle

**This is a synthetic-only surface. Nothing real ever lands here.**

The demo persona is fabricated. The substrate file (`src/substrate.json`) is
hand-authored to read like a real week without being any specific person's
week. The chat history dies with the tab. Tokens decay inside the session and
disappear on close.

## Demo-scope rules

1. **No collection.** The site never sends user input off-device.
2. **No telemetry.** No analytics, no pixel, no error-reporting service.
3. **No remote write.** The only network traffic is the initial static asset
   load and, if the user opts in, the WebLLM model weights from a CDN.
4. **No identifier persistence beyond session.**
   - `sessionStorage`: tokens (dies on tab close).
   - `localStorage`: model-size preference and the daily-call counter.
     Both are scoped, both can be wiped from DevTools, neither identifies
     the user.
5. **No "we'll add it later" exception.** If a future contributor wants
   to add a metrics endpoint, it has to amend this policy first.

## What the user types

When the user types a message into the chat surface:
- It stays in the page until the tab closes.
- It is passed to the on-device model OR matched against the scripted
  fallback. Either way it does not leave the browser.
- It is not logged. It is not persisted past session lifetime.
- It is not transformed before the user sees it echoed back.

## What about model weights?

The Qwen variants ship from a public CDN. The request for those weights is
the only outbound traffic and it is content-addressed: the model file is
public, identical for every visitor, and reveals only "someone wanted Qwen."

## Why this matters for a demo

A demo that ignores its own data posture teaches the wrong shape. The
production cue-vox chassis is built around access-as-moat (see
`maestro/docs/policies/us-constitution-access.md`). The demo enforces the
same posture at synthetic scale so the lesson lands.

---

**Established:** 2026-05-28
**Mirror of:** `maestro/docs/policies/data-sensitivity.md` (demo-scope adaptation)
