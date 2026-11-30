# Line One — Haberdash Component Showcase

Line One isn't a chat app that happens to use Haberdash. **It is a showcase of
Haberdash** — the public reference surface where the component library is seen
living in a real app, re-themed live by the VRGB theme node.

This doc maps every Line One surface to the Haberdash component it uses and the
original cue-vox feature it demonstrates. It is the working reference for the
cue-vox feature port and the proof that the showcase is honest.

> Reference design, not THE reference design — esoteric in the machinery it
> exposes, legible on the surface. Offended by trust, never a dick.

**Status legend:** ✓ shipped · ◐ partial (component in, richness pending) · ✗ absent
**Showcase strength:** ★★★ hero · ★★ strong · ★ supporting

---

## The showcase map

| Haberdash component | cue-vox feature it showcases | Line One | ★ |
|---|---|---|---|
| **state-dot** | 7-state center dot + FFT/amplitude particle emitter + live-breathe + click-to-nudge | ◐ (particles / breathe pending) | ★★★ |
| **slider** | comfort (log scale, VRGB-tinted thumb) + aperture (vertical, inverted, semantic zones) + semantic input slider — *one component, three modes* | ✗ / ◐ | ★★★ |
| **token-chip** | pinned thermal chips: type-dot, decay countdown, expiry-ranking (FLIP reflow), renewal-on-click | ◐ (thermal pending) | ★★★ |
| **activity-stream** | cue-card stream + track piles + featured rotation + per-card decay | ◐ (piles / rotation / decay pending) | ★★ |
| **dialog** | main lightbox + `--gallery` + `--yes-no` variants + gate card + challenge | ◐ | ★★ |
| **gallery** | strip / hero / compare + full-screen lightbox (auto-advance, zoom, narrate, swipe, keyboard) | ◐ (lightbox extras pending) | ★★ |
| **chat-card** | user/assistant align + SNR dot + mute/pin actions + emoji reactions + tts-speakable replay + pulled history | ◐ (richness pending) | ★★ |
| **structured-question** | yes/no + approval gate (preview-fade) + slider + text + batch ("Cue All") | ◐ | ★★ |
| **pill-toggle** | mode badges (Expressive / Live), glow-on, keyboard-toggled | ✗ | ★ |
| **drop-zone** | full-screen drag-and-drop capture overlay | ◐ (CSS in, handler unwired) | ★ |
| **menu** | the "Do" cue-sheet launcher (lazy-loaded list) | ◐ | ★ |
| **presence-dot** | challenge / calibration presence (active / away) | ✗ | ★ |
| **toggle** | light/dark theme switch | ✓ | — |
| **button · form · badge · typography** | used throughout | ✓ | — |

---

## Three hero pieces (lead the showcase here)

1. **state-dot + live particle emitter** — FFT bands → colored particles while
   speaking. The signature; nothing else looks like it.
2. **The slider trilogy** — comfort (log) + aperture (vertical/semantic) + input.
   One component proving it can be three expressive things. The best single
   argument for the system.
3. **token-chip + thermal decay** — the thermal primitive made visible
   (countdown, expiry-ranking, renewal). Esoteric machinery, legibly shown.

---

## Stays app-side (behavior, not components — never migrate upstream)

Page scaffold (drawer, canvas, pinned/stream rails, theme dock, composer),
Line-One chat semantics (seek-cite, stream-beat, SNR dot, pull-history), the
sound + ambience audio layer (crossfade, weight-driven rate), the VAD / VOICE
tuning knobs, push-to-talk, the interruption/HOLD state machine, and the
pairing/broker bouncer. These are the app; Haberdash is the vocabulary it speaks.

---

## VRGB theme = its own marketing ladder

The page is themed live by the Spectra / VRGB node — not a static snapshot. The
theme dock's "🌈 VRGB Theme" link is the top of a distinct funnel:

> themed live by VRGB → open the picker → customize → the UI Kit

Treat it as a marketing surface in its own right, separate from the chat.

---

## Organization intent (plan — pending the one-shot rethink)

- Drain `static/css/style.css` to pure app-layout; every component style comes
  from the vendored `static/css/haberdash.local.css`.
- A living `/kit` surface renders each Haberdash component in Line One's skin —
  the showcase made explicit (mirrors Haberdash's own `preview/`).
- Keep this file current as the single source of truth for the port.
- A re-vendor script keeps `haberdash.local.css` in sync with the Haberdash repo.

Execution of the reorg and the cue-vox feature port is gated behind the sync +
one-shot rethink. This catalog is the master reference for both.
