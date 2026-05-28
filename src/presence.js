// presence.js
// One pulsing-dot primitive, multi-source. Drives [data-cue-slot="presence-dot"].
//
// Replaces the conventional spinner/avatar split. Any subsystem that wants to
// signal activity publishes a custom event on `document`; multiple active
// sources stack via color shift + animation speed.
//
// Public event API (other modules publish; presence.js is the sole consumer):
//
//   document.dispatchEvent(new CustomEvent("spectra:presence", {
//     detail: { source: "model-load" | "chat-thinking" | "user-typing"
//                       | "substrate-load" | string,
//               active: boolean,
//               intensity?: number /* 0..1, optional */ }
//   }));
//
// Convention: each source publishes ONE active=true on start and ONE
// active=false on stop. Re-publishing active=true is idempotent.

const SOURCE_HUES = {
  // VRGB-aligned: cooler hues for ambient signals, warmer for user-driven.
  "model-load":     205, // teal-blue, infrastructure
  "substrate-load": 195, // cyan, infrastructure
  "chat-thinking":  260, // violet, model output
  "user-typing":    35,  // amber, human-driven
};

const DEFAULT_HUE = 218;

// Map of source -> { intensity }
const activeSources = new Map();

let dotEl = null;

function findDot() {
  return document.querySelector('[data-cue-slot="presence-dot"]');
}

function blendHue(sourceMap) {
  // Average the hues of all active sources, weighted by intensity.
  let totalWeight = 0;
  let sumX = 0;
  let sumY = 0;
  for (const [source, info] of sourceMap) {
    const hue = SOURCE_HUES[source] ?? DEFAULT_HUE;
    const weight = info.intensity || 1;
    // Convert hue (degrees) to a 2D vector so the average wraps correctly.
    const rad = (hue * Math.PI) / 180;
    sumX += Math.cos(rad) * weight;
    sumY += Math.sin(rad) * weight;
    totalWeight += weight;
  }
  if (totalWeight === 0) return DEFAULT_HUE;
  const avgRad = Math.atan2(sumY / totalWeight, sumX / totalWeight);
  let avgDeg = (avgRad * 180) / Math.PI;
  if (avgDeg < 0) avgDeg += 360;
  return avgDeg;
}

function totalIntensity(sourceMap) {
  let sum = 0;
  for (const info of sourceMap.values()) sum += info.intensity || 1;
  return sum;
}

function render() {
  if (!dotEl) dotEl = findDot();
  if (!dotEl) return;

  const count = activeSources.size;
  if (count === 0) {
    dotEl.setAttribute("data-active", "false");
    dotEl.removeAttribute("data-source-count");
    dotEl.style.setProperty("--presence-intensity", "0");
    dotEl.setAttribute("aria-label", "idle");
    return;
  }

  const hue = Math.round(blendHue(activeSources));
  const intensity = Math.min(4, totalIntensity(activeSources));

  dotEl.setAttribute("data-active", "true");
  // Clamp source-count attr to the bands the CSS knows about (1..4).
  dotEl.setAttribute("data-source-count", String(Math.min(4, count)));
  dotEl.style.setProperty("--presence-hue", String(hue));
  dotEl.style.setProperty("--presence-intensity", String(intensity));

  const sourceList = Array.from(activeSources.keys()).join(", ");
  dotEl.setAttribute("aria-label", "active: " + sourceList);
}

function handlePresenceEvent(evt) {
  const detail = evt.detail || {};
  const source = detail.source;
  if (typeof source !== "string" || source.length === 0) return;

  if (detail.active) {
    activeSources.set(source, {
      intensity: typeof detail.intensity === "number" ? detail.intensity : 1,
    });
  } else {
    activeSources.delete(source);
  }
  render();
}

// Subscribe.
document.addEventListener("spectra:presence", handlePresenceEvent);

// Initial render once the DOM is ready (in case the slot wasn't there at script eval).
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", render, { once: true });
} else {
  render();
}

// Expose a tiny imperative helper for ad-hoc consumers in the console.
// Not part of the contract; useful for debugging.
window.spectraPresence = {
  set(source, active, intensity) {
    document.dispatchEvent(
      new CustomEvent("spectra:presence", {
        detail: { source, active: !!active, intensity },
      })
    );
  },
  active() {
    return Array.from(activeSources.entries()).map(([source, info]) => ({
      source,
      intensity: info.intensity,
    }));
  },
};
