// edge-tts proxy -- free Microsoft Edge neural TTS, no API key.
//
// Routes:
//   GET /tts?text=...&voice=en-GB-SoniaNeural[&rate=+0%][&pitch=+0Hz] -> audio/mpeg
//   GET /voices                                                       -> JSON voice list
//   GET /                                                             -> health check
//
// Why this exists: the maestro-js demo is a static site, and Microsoft's free
// Edge "Read Aloud" endpoint can't be called straight from the browser (CORS +
// a signed Sec-MS-GEC token). This proxy signs the token and relays the audio.
// It holds NO secret of ours -- the TrustedClientToken below is the public
// value Microsoft ships inside the Edge browser, identical to the one the
// open-source edge-tts tool uses.
//
// Why a hand-rolled websocket: the built-in WebSocket negotiates HTTP/2 via
// ALPN, then tries WebSocket-over-HTTP/2 (RFC 8441), which Microsoft's endpoint
// rejects ("protocol error"). We instead open a raw TLS socket pinned to
// http/1.1 and do the upgrade + frame codec ourselves. Works on local Deno and
// on Deno Deploy (both support Deno.connectTls).

const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
// Microsoft 403s the websocket upgrade if this version is stale -- keep it in
// step with what edge-tts ships (edge_tts/constants.py SEC_MS_GEC_VERSION).
const GEC_VERSION = "1-143.0.3650.75";
const EDGE_HOST = "speech.platform.bing.com";
const SYNTH_PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
const ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";
const EDGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const VOICES_URL =
  "https://" + EDGE_HOST +
  "/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=" + TRUSTED_CLIENT_TOKEN;
const OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";

// Only these origins may read responses. Add your own as you need them.
const ALLOWED_ORIGINS = [
  "https://nickcottrell.github.io",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
];

const enc = new TextEncoder();
const dec = new TextDecoder();

function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && ALLOWED_ORIGINS.indexOf(origin) !== -1
    ? origin
    : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Vary": "Origin",
  };
}

// Sec-MS-GEC: SHA-256 of (windows-filetime-ticks + token), snapped to a
// 5-minute boundary. BigInt keeps the tick math exact (the value overflows
// JS safe-integer range, so plain Number arithmetic would corrupt the hash).
async function secMsGec(): Promise<string> {
  const seconds = BigInt(Math.floor(Date.now() / 1000)) + 11644473600n;
  const rounded = seconds - (seconds % 300n);
  const ticks = rounded * 10000000n;
  const data = enc.encode(ticks.toString() + TRUSTED_CLIENT_TOKEN);
  const digest = await crypto.subtle.digest("SHA-256", data);
  let out = "";
  for (const b of new Uint8Array(digest)) out += b.toString(16).padStart(2, "0");
  return out.toUpperCase();
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function safeVoice(v: string): string {
  return /^[A-Za-z0-9-]+Neural$/.test(v) ? v : "en-GB-SoniaNeural";
}
function safeRate(r: string): string {
  return /^[+-]?\d{1,3}%$/.test(r) ? r : "+0%";
}
function safePitch(p: string): string {
  return /^[+-]?\d{1,3}Hz$/.test(p) ? p : "+0Hz";
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

// --- minimal websocket framing -------------------------------------------

async function writeAll(conn: Deno.Conn, data: Uint8Array): Promise<void> {
  let off = 0;
  while (off < data.length) off += await conn.write(data.subarray(off));
}

// Client->server frames must be masked. opcode: 0x1 text, 0x2 binary.
function encodeFrame(opcode: number, payload: Uint8Array): Uint8Array {
  const len = payload.length;
  let headerLen: number;
  if (len < 126) headerLen = 2;
  else if (len < 65536) headerLen = 4;
  else headerLen = 10;
  const frame = new Uint8Array(headerLen + 4 + len);
  frame[0] = 0x80 | opcode; // FIN + opcode
  if (len < 126) {
    frame[1] = 0x80 | len;
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame[2] = (len >> 8) & 0xff;
    frame[3] = len & 0xff;
  } else {
    frame[1] = 0x80 | 127;
    const big = BigInt(len);
    for (let i = 0; i < 8; i++) frame[2 + i] = Number((big >> BigInt(8 * (7 - i))) & 0xffn);
  }
  const mask = frame.subarray(headerLen, headerLen + 4);
  crypto.getRandomValues(mask);
  for (let i = 0; i < len; i++) frame[headerLen + 4 + i] = payload[i] ^ mask[i % 4];
  return frame;
}

interface Frame { fin: boolean; opcode: number; payload: Uint8Array; total: number; }

// Parse one complete frame from the head of buf, or null if incomplete.
// Server->client frames are not masked.
function parseFrame(buf: Uint8Array): Frame | null {
  if (buf.length < 2) return null;
  const fin = (buf[0] & 0x80) !== 0;
  const opcode = buf[0] & 0x0f;
  const masked = (buf[1] & 0x80) !== 0;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = (buf[2] << 8) | buf[3];
    off = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = 0;
    for (let i = 0; i < 8; i++) len = len * 256 + buf[2 + i];
    off = 10;
  }
  let maskKey: Uint8Array | null = null;
  if (masked) {
    if (buf.length < off + 4) return null;
    maskKey = buf.subarray(off, off + 4);
    off += 4;
  }
  if (buf.length < off + len) return null;
  let payload = buf.subarray(off, off + len);
  if (maskKey) {
    const p = new Uint8Array(len);
    for (let i = 0; i < len; i++) p[i] = payload[i] ^ maskKey[i % 4];
    payload = p;
  }
  return { fin, opcode, payload, total: off + len };
}

async function synthesize(
  text: string,
  voice: string,
  rate: string,
  pitch: string,
): Promise<Uint8Array> {
  const gec = await secMsGec();
  const connId = crypto.randomUUID().replace(/-/g, "");
  const path = SYNTH_PATH +
    "?TrustedClientToken=" + TRUSTED_CLIENT_TOKEN +
    "&Sec-MS-GEC=" + gec +
    "&Sec-MS-GEC-Version=" + GEC_VERSION +
    "&ConnectionId=" + connId;

  const conn = await Deno.connectTls({
    hostname: EDGE_HOST,
    port: 443,
    alpnProtocols: ["http/1.1"],
  });

  const timer = setTimeout(() => { try { conn.close(); } catch (_e) { /* ignore */ } }, 30000);
  try {
    // --- HTTP/1.1 upgrade handshake ---
    const wsKeyBytes = new Uint8Array(16);
    crypto.getRandomValues(wsKeyBytes);
    const wsKey = btoa(String.fromCharCode(...wsKeyBytes));
    const req =
      "GET " + path + " HTTP/1.1\r\n" +
      "Host: " + EDGE_HOST + "\r\n" +
      "Pragma: no-cache\r\n" +
      "Cache-Control: no-cache\r\n" +
      "Connection: Upgrade\r\n" +
      "Upgrade: websocket\r\n" +
      "Sec-WebSocket-Key: " + wsKey + "\r\n" +
      "Sec-WebSocket-Version: 13\r\n" +
      "Origin: " + ORIGIN + "\r\n" +
      "User-Agent: " + EDGE_UA + "\r\n" +
      "Accept-Encoding: gzip, deflate, br, zstd\r\n" +
      "Accept-Language: en-US,en;q=0.9\r\n\r\n";
    await writeAll(conn, enc.encode(req));

    const readBuf = new Uint8Array(16384);
    let buf = new Uint8Array(0);

    // read until end of handshake response headers
    const append = (chunk: Uint8Array) => {
      const merged = new Uint8Array(buf.length + chunk.length);
      merged.set(buf, 0);
      merged.set(chunk, buf.length);
      buf = merged;
    };
    let headerEnd = -1;
    while (headerEnd === -1) {
      const n = await conn.read(readBuf);
      if (n === null) throw new Error("connection closed during handshake");
      append(readBuf.subarray(0, n));
      const s = dec.decode(buf);
      headerEnd = s.indexOf("\r\n\r\n");
      if (headerEnd === -1 && buf.length > 65536) throw new Error("handshake headers too large");
    }
    const status = dec.decode(buf.subarray(0, headerEnd));
    if (status.indexOf(" 101 ") === -1) {
      throw new Error("handshake not 101: " + status.split("\r\n")[0]);
    }
    buf = buf.subarray(headerEnd + 4); // leftover may contain first frames

    // --- send config + ssml ---
    const ts = new Date().toString();
    const config = JSON.stringify({
      context: {
        synthesis: {
          audio: {
            metadataoptions: { sentenceBoundaryEnabled: false, wordBoundaryEnabled: false },
            outputFormat: OUTPUT_FORMAT,
          },
        },
      },
    });
    const ssml =
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
      "<voice name='" + voice + "'>" +
      "<prosody pitch='" + pitch + "' rate='" + rate + "'>" + escapeXml(text) + "</prosody>" +
      "</voice></speak>";
    await writeAll(conn, encodeFrame(0x1,
      enc.encode(
        "X-Timestamp:" + ts + "\r\n" +
        "Content-Type:application/json; charset=utf-8\r\n" +
        "Path:speech.config\r\n\r\n" + config)));
    await writeAll(conn, encodeFrame(0x1,
      enc.encode(
        "X-RequestId:" + connId + "\r\n" +
        "Content-Type:application/ssml+xml\r\n" +
        "X-Timestamp:" + ts + "Z\r\n" +
        "Path:ssml\r\n\r\n" + ssml)));

    // --- read frames until turn.end ---
    const chunks: Uint8Array[] = [];
    let msgOpcode = 0;
    let parts: Uint8Array[] = [];
    for (;;) {
      let frame: Frame | null;
      while ((frame = parseFrame(buf)) !== null) {
        buf = buf.subarray(frame.total);
        if (frame.opcode === 0x8) { // close
          return concatChunks(chunks);
        }
        if (frame.opcode === 0x9) { // ping -> pong
          await writeAll(conn, encodeFrame(0xA, frame.payload));
          continue;
        }
        if (frame.opcode === 0x0) parts.push(frame.payload);
        else { msgOpcode = frame.opcode; parts = [frame.payload]; }
        if (!frame.fin) continue;

        const full = concatChunks(parts);
        parts = [];
        if (msgOpcode === 0x1) {
          if (dec.decode(full).indexOf("Path:turn.end") !== -1) {
            return concatChunks(chunks);
          }
        } else if (msgOpcode === 0x2) {
          const headerLen = (full[0] << 8) | full[1];
          const audio = full.subarray(2 + headerLen);
          if (audio.length) chunks.push(new Uint8Array(audio));
        }
      }
      const n = await conn.read(readBuf);
      if (n === null) return concatChunks(chunks);
      append(readBuf.subarray(0, n));
    }
  } finally {
    clearTimeout(timer);
    try { conn.close(); } catch (_e) { /* already closed */ }
  }
}

Deno.serve(async (req: Request) => {
  const url = new URL(req.url);
  const origin = req.headers.get("origin");
  const cors = corsHeaders(origin);

  if (req.method === "OPTIONS") {
    return new Response(null, { headers: cors });
  }

  if (url.pathname === "/") {
    return new Response("edge-tts proxy ok", {
      headers: Object.assign({ "Content-Type": "text/plain" }, cors),
    });
  }

  if (url.pathname === "/voices") {
    const gec = await secMsGec();
    const r = await fetch(VOICES_URL, {
      headers: {
        "Sec-MS-GEC": gec,
        "Sec-MS-GEC-Version": GEC_VERSION,
        "User-Agent": EDGE_UA,
      },
    });
    const body = await r.text();
    return new Response(body, {
      headers: Object.assign({ "Content-Type": "application/json" }, cors),
    });
  }

  if (url.pathname === "/tts") {
    const text = (url.searchParams.get("text") || "").slice(0, 2000).trim();
    const voice = safeVoice(url.searchParams.get("voice") || "en-GB-SoniaNeural");
    const rate = safeRate(url.searchParams.get("rate") || "+0%");
    const pitch = safePitch(url.searchParams.get("pitch") || "+0Hz");
    if (!text) {
      return new Response("missing text", { status: 400, headers: cors });
    }
    try {
      const audio = await synthesize(text, voice, rate, pitch);
      if (!audio.length) throw new Error("no audio returned");
      return new Response(audio, {
        headers: Object.assign({
          "Content-Type": "audio/mpeg",
          "Cache-Control": "public, max-age=86400",
        }, cors),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return new Response("tts failed: " + msg, { status: 502, headers: cors });
    }
  }

  return new Response("not found", { status: 404, headers: cors });
});
