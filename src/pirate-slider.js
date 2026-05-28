// pirate-slider.js — wire the talk-like-a-pirate slider to the thermal token store.
// OWNER: Ninja B. The input event IS the dispatch; no consumer reads happen
// before this commits.

import { createToken } from "./tokens.js";

const SLIDER_LABEL = "slider:pirate";

function semanticFor(position) {
  if (position <= 33) return "low";
  if (position <= 66) return "mid";
  return "high";
}

export function mountPirateSlider(root = document) {
  const slider = root.querySelector('[data-cue-slider="pirate"]');
  if (!slider) return null;

  // Seed at zero so consumers always find a token.
  write(slider.valueAsNumber || 0);

  slider.addEventListener("input", () => {
    write(slider.valueAsNumber);
  });

  return slider;
}

function write(position) {
  const semantic = semanticFor(position);
  // Stable id (label is "slider:pirate") — every write overwrites/reheats.
  createToken({
    label: SLIDER_LABEL,
    value: { position, semantic },
    tags: ["slider", "pirate"],
    baseTemp: 80,
    halfLifeMinutes: 3
  });
}
