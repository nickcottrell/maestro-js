// chat.js — chat sidebar behavior, slider dispatch, model + fallback orchestration.
// OWNER: Ninja B. Only manipulates DOM inside [data-cue-surface="chat"].
// Consumes tokens.js (own module) + reads substrate.json for greeting context.

// STUB — Ninja B implements:
// - mount cue-vox greeting as first message
// - wire pirate slider → createToken({ label: "slider:pirate", baseTemp: 80, halfLifeMinutes: 3 })
// - prose modulation reads token on each reply, applies pirate dialect
// - 3-cap compute guard (5 min timer / 10 msg cap / 200/day ceiling)
// - WebLLM/Qwen loader (./webllm-loader.js) with graceful fallback to scripted-fallback.json
// - "pretending to do this now" state when scripted mode is active (declared, not hidden)
