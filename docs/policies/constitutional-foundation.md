# Constitutional Foundation (compact mirror)

**Lineage:** constitution → doctrine → statute → regulation. This file is the root.
**Status:** Always active. Foundational.
**Mirrors:** the maestro constitutional foundation, condensed for demo scale.

---

## Why this exists in a demo

This is a static demo, but it carries the same trust ladder as the production
chassis. Synthetic-demo-scale rights still hold: the surface still belongs to
whoever is looking at it, the substrate is still local, and the system still
defers to the user. A demo without governance would teach the wrong lesson
about what cue-vox is.

The axioms below are extracted from the U.S. Constitution as it is applied
operationally inside maestro. Full text is canonical in
`maestro/docs/reference/us-constitution.txt`. Here we cite the principles and
say plainly how they map to this demo surface.

---

## Axioms

### 1. Enumerated powers (Article I §8 / Amendment X)

Tools act within explicitly granted authority. Powers not delegated are
reserved to the user. In the demo: the renderers (pipeline, chat, presence)
only mutate the DOM inside their own `data-cue-surface` subtree. No surface
reaches across boundaries. No script invents authority.

### 2. Due process (Amendments V / XIV)

No state is destroyed or materially altered without procedure. In the demo:
the only writable storage is `sessionStorage` (tokens) and `localStorage`
(model-size preference, daily-call counter). Both are bounded, scoped, and
visible to the user via DevTools. There are no silent mutations.

### 3. Unreasonable search and seizure (Amendment IV)

The user's data is secure against unauthorized access. In the demo: there is
no user data. The persona is synthetic. The substrate is hardcoded. There is
no telemetry, no analytics, no remote write.

### 4. Freedom of speech (Amendment I)

The system does not censor, suppress, or editorialize the user's output. In
the demo: messages are passed through as authored. The "talk like a pirate"
slider is a transparent dispatch knob — the user sets it, the chassis honors
it.

### 5. Equal protection (Amendment XIV)

All tokens cool on the same curve. All renderers consume the same `tokens.js`
API. No surface receives preferential treatment.

### 6. Separation of powers (Articles I, II, III)

Definition, execution, and evaluation do not collapse into a single layer:
- **Definition** lives in `docs/policies/` (this directory).
- **Execution** lives in `src/` (the surface modules).
- **Evaluation** is the user, reading the rendered surface and the source.

### 7. Supremacy clause (Article VI)

When two policies disagree, the reading more consistent with these axioms
prevails. When a policy and the user disagree, the user prevails — rights
retained by the people (Amendments IX, X).

### 8. Right to amend (Article V)

The demo's policies live in version control. Amendments are commits. The
constitution itself is amended only by the user.

---

## What the demo specifically does **not** do

- Does not phone home.
- Does not write to disk outside the browser sandbox.
- Does not exfiltrate the typed message.
- Does not "improve" the user's input before the model sees it.
- Does not log to a remote endpoint.

If any of those appear in the codebase later, they violate this foundation
and the surface should refuse to ship.

---

**Established:** 2026-05-28 (mirror of maestro foundation 2026-04-15)
**Authority:** user directive
**Reference:** `maestro/docs/policies/constitutional-foundation.md`
