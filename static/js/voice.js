// voice.js — push-to-talk (Web Speech Recognition) + TTS (Speech Synthesis).
//
// Both are pure browser Web Speech APIs — nothing crosses to a server WE run.
// (Chrome's best voices and its recognition are network-backed by Google via
// the browser itself; no backend or key of ours is involved.) Push-to-talk is
// Chromium-strong (Chrome / Edge / Brave) and Safari-via-webkit; TTS is
// universal but voice quality varies by OS/browser — on Chrome we prefer the
// Google network voices, which are the best free option with no backend.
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
let _preferredVoice = null; // resolved by initTTS to the best available voice
let _voiceLocked = false;   // true once the user explicitly setVoice()
let _ttsEnabled = true;
let _speakSeq = 0;          // bumped on stop / new utterance to kill the chunk chain

// Best free TTS on Chrome with no backend: Chrome ships Google's network
// voices (localService=false), which sound markedly better than the local OS
// voices. Audio is synthesized by the browser via Google -- it never touches
// any server we run. We prefer a British female (closest to the voice Nick
// liked), then British male, then US, then any Google voice, then fall back to
// the best local English voice on systems without the Google set (Safari, etc).
const VOICE_PREFERENCES = [
  (v) => v.name === "Google UK English Female",
  (v) => v.name === "Google UK English Male",
  (v) => v.name === "Google US English",
  (v) => /^Google/.test(v.name) && /^en/i.test(v.lang),
  (v) => v.localService && /^en-GB/i.test(v.lang) && v.default,
  (v) => v.localService && /^en-GB/i.test(v.lang),
  (v) => v.localService && /^en/i.test(v.lang) && v.default,
  (v) => v.localService && /^en/i.test(v.lang),
  (v) => /^en/i.test(v.lang),
];

function pickBestVoice(voices) {
  if (!voices || !voices.length) return null;
  for (const pref of VOICE_PREFERENCES) {
    const match = voices.find(pref);
    if (match) return match;
  }
  return voices.find((v) => v.default) || voices[0];
}

export function initTTS() {
  if (typeof window === "undefined" || !window.speechSynthesis) {
    log.warn("speechSynthesis unavailable in this browser");
    return false;
  }
  const loadVoices = () => {
    _voices = window.speechSynthesis.getVoices() || [];
    if (!_voiceLocked) _preferredVoice = pickBestVoice(_voices);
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
  if (!_ttsEnabled || !text || typeof window === "undefined" || !window.speechSynthesis) {
    return Promise.resolve();
  }
  window.speechSynthesis.cancel(); // interrupt prior speech
  const mySeq = ++_speakSeq;       // claim this utterance; stop/replace invalidates it
  const chunks = chunkText(text);
  log.info("TTS speak · " + text.length + " chars · " + chunks.length + " chunk(s) · " +
    (_preferredVoice ? _preferredVoice.name : "system default"));
  // Speak chunks in sequence, but bail the whole chain the moment we're stopped
  // or superseded — otherwise cancel() just advances us to the next chunk.
  return chunks
    .reduce((p, chunk) => p.then(() => {
      if (mySeq !== _speakSeq) return; // stopped or a newer utterance took over
      return speakChunk(chunk);
    }), Promise.resolve())
    .then(() => { if (mySeq === _speakSeq) log.info("TTS end · " + text.length + " chars"); });
}

// Google's network voices truncate long utterances (~200+ chars) and Chrome
// stalls synthesis after ~15s. We dodge both: split into sentence-sized chunks
// and run a resume() heartbeat while each chunk speaks.
const CHUNK_LIMIT = 200;

function chunkText(text) {
  const sentences = text.match(/[^.!?]+[.!?]+[\s]*|[^.!?]+$/g) || [text];
  const chunks = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && (cur + s).length > CHUNK_LIMIT) {
      chunks.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) chunks.push(cur.trim());
  return chunks;
}

// Resolve the voice fresh at speak-time. Chrome loads its Google network
// voices asynchronously, so the pick made at init can land on a worse local
// voice before the good ones arrive. Re-picking here means the best available
// voice always wins by the time we actually speak — unless the user locked a
// choice via setVoice().
function resolveVoice() {
  if (_voiceLocked) return _preferredVoice;
  if (typeof window === "undefined" || !window.speechSynthesis) return _preferredVoice;
  const live = window.speechSynthesis.getVoices() || [];
  if (live.length) {
    _voices = live;
    const best = pickBestVoice(live);
    if (best) _preferredVoice = best;
  }
  return _preferredVoice;
}

function speakChunk(text) {
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const voice = resolveVoice();
    if (voice) u.voice = voice;
    u.rate = 1.0;
    u.pitch = 1.0;
    const beat = setInterval(() => {
      if (window.speechSynthesis.speaking) window.speechSynthesis.resume();
      else clearInterval(beat);
    }, 10000);
    u.onend = () => { clearInterval(beat); resolve(); };
    u.onerror = (e) => { clearInterval(beat); log.warn("TTS error", e); resolve(); };
    window.speechSynthesis.speak(u);
  });
}

// Optional: caller can override the voice if they want a specific one later.
// setVoice("Samantha") or setVoice(null) to reset to system default.
export function setVoice(nameOrVoice) {
  if (!nameOrVoice) {
    // Unlock and let the auto-picker take over again (resolved at speak-time).
    _voiceLocked = false;
    _preferredVoice = null;
    log.info("TTS voice · reset to auto-pick (best available)");
    return;
  }
  if (typeof nameOrVoice === "string") {
    const match = _voices.find((v) => v.name === nameOrVoice);
    if (match) {
      _preferredVoice = match;
      _voiceLocked = true;
      log.info("TTS voice · locked · " + match.name + " · " + match.lang);
    } else {
      log.warn("TTS voice · no match for '" + nameOrVoice + "'");
    }
    return;
  }
  _preferredVoice = nameOrVoice;
  _voiceLocked = true;
}

// What voice will actually speak right now (resolves the auto-pick fresh).
export function currentVoice() {
  const v = resolveVoice();
  if (!v) return null;
  return { name: v.name, lang: v.lang, local: !!v.localService, locked: _voiceLocked };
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
// with a short pause between. Default filter is all English voices, so the
// Google network voices (the good ones on Chrome) show up alongside locals.
//
// opts.filter  : (voice) => bool    (default: English)
// opts.text    : string             (default: DEFAULT_SAMPLE)
// opts.gapMs   : number             (default: 400ms between voices)
//
// Returns a promise that resolves when the walk finishes. Cancel mid-walk
// with SpectraVoice.stopSpeaking() — but the loop won't exit until the
// current utterance ends.
export async function previewAll(opts) {
  opts = opts || {};
  const filter = opts.filter || ((v) => /^en/i.test(v.lang));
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
  google:        (v) => /^Google/.test(v.name),
};

export function stopSpeaking() {
  _speakSeq++; // invalidate any in-flight chunk chain so it stops cold
  if (typeof window !== "undefined" && window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
  log.info("TTS stopped");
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

// One-shot capture: listen for a single utterance and resolve its transcript.
// Self-contained (its own recognition instance) so it never tangles with the
// held-SPACE push-to-talk singleton. Used to serve second-screen surfaces that
// borrow the main screen's voice interface instead of running their own STT.
export function recognizeOnce(opts) {
  opts = opts || {};
  const onInterim = opts.onInterim || (() => {});
  const SR = (typeof window !== "undefined") &&
    (window.SpeechRecognition || window.webkitSpeechRecognition);
  return new Promise((resolve, reject) => {
    if (!SR) { reject(new Error("speech-recognition-unavailable")); return; }
    const rec = new SR();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = "en-US";
    let finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const t = r[0] && r[0].transcript;
        if (!t) continue;
        if (r.isFinal) finalText += t + " "; else interim += t;
      }
      const live = (finalText + interim).trim();
      if (live) onInterim(live);
    };
    rec.onerror = (e) => reject(new Error(e.error || "recognition-error"));
    rec.onend = () => resolve(finalText.trim());
    try { rec.start(); } catch (e) { reject(e); }
  });
}

if (typeof window !== "undefined") {
  window.SpectraVoice = {
    initTTS,
    speak,
    stopSpeaking,
    setTTSEnabled,
    isTTSEnabled,
    setVoice,
    currentVoice,
    listVoices,
    previewVoice,
    previewAll,
    previewFilters,
    initPushToTalk,
    stopRecognition,
    recognizeOnce,
  };

  // Serve voice capture to second-screen surfaces (e.g. the Playback popup).
  // The main screen IS the voice interface; second screens borrow it rather
  // than running their own STT. Protocol: the child posts
  //   { source: "playback", type: "voice-request", requestId }
  // and we reply to it with voice-interim (live) then voice-result / voice-error.
  window.addEventListener("message", (event) => {
    const d = event.data;
    if (!d || d.source !== "playback") return;
    if (d.type === "ping") {
      try { event.source.postMessage({ source: "maestro-js", type: "pong" }, event.origin || "*"); } catch (e) {}
      return;
    }
    if (d.type === "voice-request") { handleVoiceRequest(event, d); return; }
    if (d.type === "ack") { handlePlaybackAck(d); return; }
    if (d.type === "handoff") { handlePlaybackHandoff(d, event.source); return; }
  });

  function handleVoiceRequest(event, d) {
    const reply = (payload) => {
      try {
        event.source.postMessage(
          Object.assign({ source: "maestro-js", requestId: d.requestId }, payload),
          event.origin || "*"
        );
      } catch (e) { /* child gone */ }
    };
    // Bring the voice cockpit forward so it can grab the mic, then capture.
    try { window.focus(); } catch (e) { /* focus policy */ }
    recognizeOnce({ onInterim: (text) => reply({ type: "voice-interim", text }) })
      .then((transcript) => reply({ type: "voice-result", transcript }))
      .catch((err) => reply({ type: "voice-error", error: String((err && err.message) || err) }));
  }

  // The Tape Deck hands off a moment into Line One's stateful tape-deck flow
  // (say-ready / capture-note for comment; ~3-turn exchange for discuss). The
  // deck window is passed through so captured notes record back to the session.
  // A comment was pinned in the deck. Print it in the chat and give a spoken
  // nod — cue-vox acknowledging the comment verbally.
  function handlePlaybackAck(d) {
    try { window.focus(); } catch (e) { /* focus policy */ }
    if (window.SpectraDemo && typeof window.SpectraDemo.tapeAck === "function") {
      window.SpectraDemo.tapeAck(d.note, d.timestamp);
    } else {
      speak("Noted.");
    }
  }

  function handlePlaybackHandoff(d, source) {
    try { window.focus(); } catch (e) { /* focus policy */ }
    if (window.SpectraDemo && typeof window.SpectraDemo.tapeDeck === "function") {
      window.SpectraDemo.tapeDeck(d.kind, {
        t: d.t_seconds, timestamp: d.timestamp, title: d.title, note: d.note,
        context: d.context, source: source,
      });
    } else {
      speak(d.kind === "comment" ? "Ready." : "Let's talk about that moment.");
    }
  }
}
