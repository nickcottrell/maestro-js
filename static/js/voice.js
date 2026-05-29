// voice.js — push-to-talk (Web Speech Recognition) + TTS (Speech Synthesis).
//
// Both are pure browser APIs — nothing crosses to a server. Push-to-talk is
// Chromium-strong (Chrome / Edge / Brave) and Safari-via-webkit; TTS is
// universal but voice quality varies wildly by OS/browser.
//
// Public API:
//   initTTS()                            -> bool      (picks a preferred voice)
//   speak(text)                          -> Promise   (resolves on utterance end)
//   stopSpeaking()                       -> void
//   setTTSEnabled(bool)                  -> void
//   isTTSEnabled()                       -> bool
//   initPushToTalk({ onTranscript, onStart, onEnd, onError })  -> bool
//   stopRecognition()                    -> void

import { make as makeLog } from "./log.js";
const log = makeLog("voice");

// ============================================
// TTS
// ============================================

let _voices = [];
let _preferredVoice = null; // resolved by initTTS to the macOS-matching voice
let _ttsEnabled = true;

// --- Edge neural TTS (free, via the edge-tts proxy) ---------------------
// The proxy fetches Microsoft's free Edge "Read Aloud" neural voices and
// returns MP3 -- no API key. Set _edgeEndpoint to your deployed Deno URL.
// When the proxy is unreachable, speak() falls back to speechSynthesis so
// the demo never goes mute.
let _edgeEndpoint = "https://maestro-js-tts.deno.dev/tts";
let _useEdge = true;
let _edgeVoice = "en-GB-SoniaNeural"; // Samantha-class British female
let _currentAudio = null;

// Picked voice for the demo: Tessa (macOS en-ZA). Falls back to a local
// English voice if Tessa isn't installed on the visitor's system.
const PREFERRED_NAME = "Tessa";

function pickCueVoxLikeVoice(voices) {
  if (!voices || !voices.length) return null;
  const named = voices.find((v) => v.name === PREFERRED_NAME);
  if (named) return named;
  const locals = voices.filter((v) => v.localService);
  const localEn = locals.filter((v) => /^en/i.test(v.lang));
  return (
    localEn.find((v) => v.default) ||
    localEn.find((v) => /^en-us/i.test(v.lang)) ||
    localEn[0] ||
    locals.find((v) => v.default) ||
    locals[0] ||
    voices.find((v) => v.default) ||
    voices[0]
  );
}

export function initTTS() {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    log.warn("speechSynthesis unavailable in this browser");
    return false;
  }
  const loadVoices = () => {
    _voices = window.speechSynthesis.getVoices() || [];
    _preferredVoice = pickCueVoxLikeVoice(_voices);
    if (_preferredVoice) {
      log.boot("TTS ready · " + _preferredVoice.name + " · " + _preferredVoice.lang +
        " · local=" + (_preferredVoice.localService ? "yes" : "no") +
        " · " + _voices.length + " voices available (use SpectraVoice.listVoices() to see all)");
    } else {
      log.warn("TTS ready · no voices available yet");
    }
  };
  loadVoices();
  window.speechSynthesis.addEventListener("voiceschanged", loadVoices);
  return true;
}

export function speak(text) {
  if (!_ttsEnabled || !text || typeof window === "undefined") {
    return Promise.resolve();
  }
  stopSpeaking(); // interrupt any prior speech (edge audio or synthesis)
  if (_useEdge && _edgeEndpoint) {
    return speakViaEdge(text).catch((e) => {
      log.warn("edge-tts unavailable, using system voice · " + (e && e.message ? e.message : e));
      return speakViaSynthesis(text);
    });
  }
  return speakViaSynthesis(text);
}

// Edge neural voice path: fetch MP3 from the proxy, play it via <audio>.
// Rejects on fetch/playback failure so speak() can fall back.
function speakViaEdge(text) {
  const url = _edgeEndpoint +
    "?voice=" + encodeURIComponent(_edgeVoice) +
    "&text=" + encodeURIComponent(text);
  log.info("TTS speak · edge · " + text.length + " chars · " + _edgeVoice);
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error("proxy " + res.status);
    return res.blob();
  }).then((blob) => new Promise((resolve, reject) => {
    const objUrl = URL.createObjectURL(blob);
    const audio = new Audio(objUrl);
    _currentAudio = audio;
    const cleanup = () => {
      URL.revokeObjectURL(objUrl);
      if (_currentAudio === audio) _currentAudio = null;
    };
    audio.onended = () => { log.info("TTS end · edge · " + text.length + " chars"); cleanup(); resolve(); };
    audio.onerror = () => { cleanup(); resolve(); }; // played-but-errored: don't double-speak
    audio.play().catch((e) => { cleanup(); reject(e); }); // blocked/failed: let speak() fall back
  }));
}

// System speechSynthesis path -- the universal fallback.
function speakViaSynthesis(text) {
  if (typeof window === "undefined" || !window.speechSynthesis) return Promise.resolve();
  return new Promise((resolve) => {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    // Leave u.voice unset → browser picks the system default. Only override
    // if the caller explicitly chose a voice via setVoice(name).
    if (_preferredVoice) u.voice = _preferredVoice;
    u.rate = 1.05;
    u.pitch = 1.0;
    u.onend = () => {
      log.info("TTS end · " + text.length + " chars");
      resolve();
    };
    u.onerror = (e) => {
      log.warn("TTS error", e);
      resolve();
    };
    log.info("TTS speak · system · " + text.length + " chars · " + (_preferredVoice ? _preferredVoice.name : "system default"));
    window.speechSynthesis.speak(u);
  });
}

// Optional: caller can override the voice if they want a specific one later.
// setVoice("Samantha") or setVoice(null) to reset to system default.
export function setVoice(nameOrVoice) {
  if (!nameOrVoice) {
    _preferredVoice = null;
    log.info("TTS voice · reset to system default");
    return;
  }
  if (typeof nameOrVoice === "string") {
    const match = _voices.find((v) => v.name === nameOrVoice);
    if (match) {
      _preferredVoice = match;
      log.info("TTS voice · " + match.name + " · " + match.lang);
    } else {
      log.warn("TTS voice · no match for '" + nameOrVoice + "'");
    }
    return;
  }
  _preferredVoice = nameOrVoice;
}

export function listVoices() {
  return _voices.map((v) => ({ name: v.name, lang: v.lang, default: !!v.default, local: !!v.localService }));
}

// ============================================
// Voice preview helpers (console-friendly)
// ============================================

const DEFAULT_SAMPLE = "Hi, I'm cue-vox. This is what I sound like.";

// Speak one sample line in a specific voice (no side effects on _preferredVoice).
// Accepts a voice object OR a name string. Returns a promise that resolves on end.
export function previewVoice(nameOrVoice, sampleText) {
  if (typeof window === "undefined" || !window.speechSynthesis) return Promise.resolve();
  const text = sampleText || DEFAULT_SAMPLE;
  const voice = typeof nameOrVoice === "string"
    ? _voices.find((v) => v.name.toLowerCase() === nameOrVoice.toLowerCase())
    : nameOrVoice;
  if (!voice) {
    log.warn("previewVoice · no match for '" + nameOrVoice + "'");
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.rate = 1.05;
    u.pitch = 1.0;
    u.onend = resolve;
    u.onerror = resolve;
    log.info("preview · " + voice.name + " · " + voice.lang);
    window.speechSynthesis.speak(u);
  });
}

// Walk through a filtered set of voices, speaking the sample line in each
// with a short pause between. Default filter is local English voices —
// the ones that sound natural, not the Google cloud ones.
//
// opts.filter  : (voice) => bool    (default: local English)
// opts.text    : string             (default: DEFAULT_SAMPLE)
// opts.gapMs   : number             (default: 400ms between voices)
//
// Returns a promise that resolves when the walk finishes. Cancel mid-walk
// with SpectraVoice.stopSpeaking() — but the loop won't exit until the
// current utterance ends.
export async function previewAll(opts) {
  opts = opts || {};
  const filter = opts.filter || ((v) => v.localService && /^en/i.test(v.lang));
  const sample = opts.text || DEFAULT_SAMPLE;
  const gapMs = typeof opts.gapMs === "number" ? opts.gapMs : 400;
  const voices = _voices.filter(filter);
  log.beat("previewAll · " + voices.length + " voices");
  for (const v of voices) {
    log.info("→ " + v.name + " (" + v.lang + ")");
    await previewVoice(v, sample);
    if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
  }
  log.info("previewAll · done");
}

// Convenience filter sets so the console call is short.
export const previewFilters = {
  all:           () => true,
  local:         (v) => v.localService,
  english:       (v) => /^en/i.test(v.lang),
  localEnglish:  (v) => v.localService && /^en/i.test(v.lang),
  enUS:          (v) => /^en-us/i.test(v.lang),
  enUSLocal:     (v) => v.localService && /^en-us/i.test(v.lang),
};

export function stopSpeaking() {
  if (_currentAudio) {
    try { _currentAudio.pause(); } catch (e) { /* ignore */ }
    _currentAudio = null;
  }
  if (typeof window !== "undefined" && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  log.info("TTS stopped");
}

// ============================================
// Edge voice controls + preview
// ============================================

// Curated set for the console preview walk. The British female voices are
// the Samantha-class quality target; the rest are handy alternates.
export const EDGE_VOICES = [
  { name: "en-GB-SoniaNeural",   label: "Sonia · British female (Samantha-class)" },
  { name: "en-GB-LibbyNeural",   label: "Libby · British female" },
  { name: "en-GB-RyanNeural",    label: "Ryan · British male" },
  { name: "en-GB-ThomasNeural",  label: "Thomas · British male" },
  { name: "en-US-JennyNeural",   label: "Jenny · US female" },
  { name: "en-US-AriaNeural",    label: "Aria · US female" },
];

export function setEdgeEndpoint(url) {
  _edgeEndpoint = url || "";
  log.info("edge endpoint · " + (_edgeEndpoint || "(disabled)"));
}

export function setEdgeVoice(name) {
  _edgeVoice = name || _edgeVoice;
  log.info("edge voice · " + _edgeVoice);
}

export function setUseEdge(on) {
  _useEdge = !!on;
  log.info("edge TTS " + (on ? "enabled" : "disabled (system voice only)"));
}

// Speak one sample line in a given edge voice without changing the default.
export function previewEdge(voiceName, sampleText) {
  const prev = _edgeVoice;
  _edgeVoice = voiceName || _edgeVoice;
  return speakViaEdge(sampleText || DEFAULT_SAMPLE)
    .catch((e) => { log.warn("previewEdge failed · " + (e && e.message ? e.message : e)); })
    .finally(() => { _edgeVoice = prev; });
}

// Walk the curated edge voices, speaking the sample in each with a pause.
export async function previewEdgeAll(sampleText, gapMs) {
  const text = sampleText || DEFAULT_SAMPLE;
  const gap = typeof gapMs === "number" ? gapMs : 500;
  log.beat("previewEdgeAll · " + EDGE_VOICES.length + " voices");
  for (const v of EDGE_VOICES) {
    log.info("→ " + v.label);
    await previewEdge(v.name, text);
    if (gap > 0) await new Promise((r) => setTimeout(r, gap));
  }
  log.info("previewEdgeAll · done");
}

export function setTTSEnabled(on) {
  _ttsEnabled = !!on;
  if (!on) stopSpeaking();
  log.info("TTS " + (on ? "enabled" : "disabled"));
}

export function isTTSEnabled() {
  return _ttsEnabled;
}

// ============================================
// Push-to-talk (Web Speech Recognition)
// ============================================

let _recognition = null;
let _isRecording = false;
let _hotkeyHeld = false;

function isInputFocused() {
  const t = document.activeElement;
  if (!t) return false;
  if (t === document.body) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || t.isContentEditable;
}

export function initPushToTalk(opts) {
  opts = opts || {};
  const onTranscript = opts.onTranscript || (() => {});
  const onStart = opts.onStart || (() => {});
  const onEnd = opts.onEnd || (() => {});
  const onError = opts.onError || (() => {});

  const SR = (typeof window !== "undefined") &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  if (!SR) {
    log.warn("SpeechRecognition unavailable in this browser — push-to-talk disabled");
    return false;
  }

  _recognition = new SR();
  // True push-to-talk: keep listening while key is held; only stop on keyup.
  // Interim results let us populate the textarea live as the visitor speaks.
  _recognition.continuous = true;
  _recognition.interimResults = true;
  _recognition.lang = "en-US";

  const onInterim = opts.onInterim || (() => {});
  let _finalTranscript = "";

  _recognition.onstart = () => {
    log.beat("PTT recognition start");
    _finalTranscript = "";
    onStart();
  };
  _recognition.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const result = e.results[i];
      const text = result[0] && result[0].transcript;
      if (!text) continue;
      if (result.isFinal) {
        _finalTranscript += text + " ";
      } else {
        interim += text;
      }
    }
    const liveLabel = (_finalTranscript + interim).trim();
    if (liveLabel) onInterim(liveLabel);
  };
  _recognition.onerror = (e) => {
    log.warn("PTT recognition error · " + e.error);
    _isRecording = false;
    onError(e.error);
  };
  _recognition.onend = () => {
    _isRecording = false;
    const transcript = _finalTranscript.trim();
    _finalTranscript = "";
    if (transcript) {
      log.info("PTT submit · " + transcript.length + " chars · \"" + transcript + "\"");
      onTranscript(transcript);
    } else {
      log.info("PTT submit · empty (no speech captured)");
    }
    onEnd();
  };

  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    if (e.repeat || _hotkeyHeld) return;
    if (isInputFocused()) return;
    _hotkeyHeld = true;
    e.preventDefault();
    startRecognition();
  });

  document.addEventListener("keyup", (e) => {
    if (e.code !== "Space") return;
    if (!_hotkeyHeld) return;
    _hotkeyHeld = false;
    if (_isRecording) {
      stopRecognition();
    }
  });

  log.boot("push-to-talk ready · hold SPACE outside the textarea");
  return true;
}

function startRecognition() {
  if (!_recognition || _isRecording) return;
  try {
    _isRecording = true;
    _recognition.start();
  } catch (e) {
    _isRecording = false;
    log.warn("recognition.start threw", e);
  }
}

export function stopRecognition() {
  if (!_recognition || !_isRecording) return;
  try {
    _recognition.stop();
  } catch (e) {
    log.warn("recognition.stop threw", e);
  }
}

if (typeof window !== "undefined") {
  window.SpectraVoice = {
    initTTS,
    speak,
    stopSpeaking,
    setTTSEnabled,
    isTTSEnabled,
    setVoice,
    listVoices,
    previewVoice,
    previewAll,
    previewFilters,
    // edge neural TTS
    setEdgeEndpoint,
    setEdgeVoice,
    setUseEdge,
    previewEdge,
    previewEdgeAll,
    EDGE_VOICES,
    initPushToTalk,
    stopRecognition,
  };
}
