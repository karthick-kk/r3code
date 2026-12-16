// client-runtime/voice-input/stream.ts over /ws/voice. The native recorder supplies a growing 16 kHz mono
// Float32 WAV. Keep any backlog in that file, not in the JS heap, while the environment acknowledges frames.
import fs from "fs/promises";

export const SPEECH_STREAM_PATH = "/ws/voice";
export const SPEECH_STREAM_MAX_CHUNK_BYTES = 16_000 * 4;
export type ReadFileRange = (path: string, offset: number, length: number) => Promise<Uint8Array>;

/** NSH extension on the default object, absent from older hosts and the published types. */
export function nativeReadFileRange(): ReadFileRange | null {
  const read = (fs as typeof fs & { readFileRange?: ReadFileRange })?.readFileRange;
  return typeof read === "function" ? read.bind(fs) : null;
}

export interface SpeechStreamText { committed: string; tentative: string }

/** The socket the stream speaks over (the global WebSocket in the app, a fake in tests). */
export interface SocketLike {
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(event: "open" | "close" | "error", listener: () => void): void;
  addEventListener(event: "message", listener: (event: { data: unknown }) => void): void;
}

/** shared/speech.ts encodeSpeechPcm16. WAV samples can start at an unaligned byte offset after padding. */
function encodeSpeechPcm16(pcm: Uint8Array): Uint8Array {
  // Both native Mac architectures are little-endian. Only an unaligned first block needs a copy.
  const aligned = pcm.byteOffset % 4 ? pcm.slice() : pcm;
  const samples = new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4);
  const encoded = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i]!;
    encoded[i] = sample <= -1 ? -32768 : sample >= 1 ? 32767 : Math.round(sample < 0 ? sample * 32768 : sample * 32767);
  }
  return new Uint8Array(encoded.buffer);
}

/** openSpeechStream: two outstanding frames, a revision check on every update, a 120 s response deadline. */
export function openSpeechStream(input: {
  socket: SocketLike;
  options: unknown;
  audioEncoding?: "pcm16" | "float32";
  partialText?: boolean;
  canSend: () => boolean;
  onText: (text: SpeechStreamText) => void;
  onError: (error: Error) => void;
}) {
  const socket = input.socket;
  const audioEncoding = input.audioEncoding ?? "float32";
  let resolveFinal!: (text: string) => void;
  let rejectFinal!: (error: Error) => void;
  const final = new Promise<string>((resolve, reject) => { resolveFinal = resolve; rejectFinal = reject; });
  void final.catch(() => undefined);
  const queue: Uint8Array[] = [];
  let inFlight = 0;
  let drained: Promise<void> | undefined;
  let release: (() => void) | undefined;
  const unblock = () => { release?.(); release = undefined; drained = undefined; };
  let finishing = false;
  let finishSent = false;
  let closed = false;
  let isReady = false;
  let revision = -1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => { if (timer !== undefined) clearTimeout(timer); queue.length = 0; unblock(); };
  const fail = (error: Error, notify = true) => {
    if (closed) return;
    closed = true;
    cleanup();
    rejectFinal(error);
    socket.close();
    if (notify) input.onError(error);
  };
  const armTimeout = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => fail(new Error("Live transcription stopped responding.")), 120_000);
  };
  const pump = () => {
    if (!isReady || closed || finishSent) return;
    if (!input.canSend()) { fail(new Error("Voice consent was revoked.")); return; }
    while (inFlight < 2 && queue.length) {
      const chunk = queue.shift()!;
      inFlight++;
      armTimeout();
      socket.send(chunk);
    }
    if (!queue.length) unblock();
    // The server handles frames in order: finish can follow the last send before its acknowledgement.
    if (finishing && !queue.length && !finishSent && !closed) {
      finishSent = true;
      armTimeout();
      socket.send(JSON.stringify({ type: "finish" }));
    }
  };
  socket.addEventListener("open", () => {
    if (closed) return;
    if (!input.canSend()) { fail(new Error("Voice consent was revoked.")); return; }
    try {
      socket.send(JSON.stringify({
        type: "start", options: input.options,
        ...(audioEncoding === "pcm16" ? { audioEncoding } : {}),
        ...(input.partialText === false ? { partialText: false } : {}),
      }));
    } catch { fail(new Error("Could not connect to live transcription.")); }
  });
  socket.addEventListener("message", (event) => {
    if (closed) return;
    if (!input.canSend()) { fail(new Error("Voice consent was revoked.")); return; }
    try {
      const message = JSON.parse(String(event.data)) as { type?: string; revision?: number; text?: unknown; message?: unknown };
      switch (message.type) {
        case "ready":
          if (isReady) throw new Error("Unexpected speech stream response.");
          isReady = true;
          if (timer !== undefined) clearTimeout(timer);
          pump();
          break;
        case "update": {
          if (!inFlight || typeof message.revision !== "number" || !Number.isInteger(message.revision) || message.revision < revision) throw new Error("Unexpected speech stream response.");
          revision = message.revision;
          inFlight--;
          if (timer !== undefined) clearTimeout(timer);
          const text = message.text as SpeechStreamText | null;
          if (text && typeof text.committed === "string" && typeof text.tentative === "string") input.onText(text);
          pump();
          if (!closed && (inFlight || finishSent)) armTimeout();
          break;
        }
        case "finished":
          if (!finishSent || typeof message.text !== "string") throw new Error("Unexpected speech stream response.");
          closed = true;
          cleanup();
          resolveFinal(message.text);
          socket.close();
          break;
        case "error":
          fail(new Error(typeof message.message === "string" ? message.message : "Live transcription failed."));
          break;
        default:
          throw new Error("Invalid speech stream response.");
      }
    } catch (error) {
      fail(error instanceof Error ? error : new Error("Invalid speech stream response."));
    }
  });
  socket.addEventListener("close", () => fail(new Error("The voice connection closed. Please record again.")));
  socket.addEventListener("error", () => fail(new Error("Could not connect to live transcription.")));
  armTimeout();
  return {
    audioEncoding,
    /** The WAV producer waits for this block to leave the queue before reading another range. */
    feed(pcm: Uint8Array) {
      if (closed || finishing) return;
      if (!input.canSend()) { fail(new Error("Voice consent was revoked.")); return; }
      if (pcm.byteLength % 4) { fail(new Error("Incomplete microphone sample.")); return; }
      const bytes = audioEncoding === "pcm16" ? encodeSpeechPcm16(pcm) : pcm;
      let offset = 0;
      while (offset < bytes.length) {
        const tail = queue[queue.length - 1];
        const available = tail ? SPEECH_STREAM_MAX_CHUNK_BYTES - tail.byteLength : 0;
        if (tail && available > 0) {
          const appended = Math.min(available, bytes.length - offset);
          const merged = new Uint8Array(tail.byteLength + appended);
          merged.set(tail);
          merged.set(bytes.subarray(offset, offset + appended), tail.byteLength);
          queue[queue.length - 1] = merged;
          offset += appended;
          continue;
        }
        const chunk = bytes.slice(offset, offset + SPEECH_STREAM_MAX_CHUNK_BYTES);
        queue.push(chunk);
        offset += chunk.byteLength;
      }
      try { pump(); } catch { fail(new Error("Could not send microphone audio.")); }
      if (queue.length) return drained ??= new Promise<void>((resolve) => { release = resolve; });
    },
    finish() {
      finishing = true;
      try { pump(); } catch { fail(new Error("Could not finish live transcription.")); }
      return final;
    },
    cancel() { fail(new Error("Voice transcription was cancelled."), false); },
  };
}

/** Where a WAV's sample data starts once its `data` chunk header is written (AVAudioRecorder may pad with FLLR first). */
export function wavDataStart(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!);
    if (id === "data") return offset + 8;
    const size = view.getUint32(offset + 4, true);
    offset += 8 + size + (size % 2);
  }
  return null;
}

// Two seconds of native Float32, one full PCM16 frame; well below the host's 1 MiB range maximum.
const WAV_BLOCK_BYTES = 2 * SPEECH_STREAM_MAX_CHUNK_BYTES;
const EMPTY = new Uint8Array(0);

/** Single-reader cursor. During capture the data size is a placeholder; after stop it excludes any trailing chunks. */
export function followWav(path: string, read: ReadFileRange) {
  let start = 0;
  let offset = 0;
  let end: number | undefined;
  let first: Uint8Array | undefined;
  async function locate(final: boolean): Promise<boolean> {
    if (start) return true;
    let header: Uint8Array;
    try { header = await read(path, 0, WAV_BLOCK_BYTES); } catch (cause) {
      if (final) throw cause;
      return false; // The recorder may not have created the file yet.
    }
    const found = wavDataStart(header);
    if (found === null) {
      if (final || header.byteLength >= WAV_BLOCK_BYTES) throw new Error("Missing WAV data chunk.");
      return false;
    }
    start = offset = found;
    first = header.subarray(start);
    return true;
  }
  async function finalDataBytes(): Promise<number> {
    if (end === undefined) {
      await locate(true);
      const field = await read(path, start - 4, 4);
      const length = new DataView(field.buffer, field.byteOffset, field.byteLength).getUint32(0, true);
      if (!length || length % 4 || start + length < offset) throw new Error("Invalid final WAV length.");
      end = start + length;
    }
    return end - start;
  }
  return {
    /** On stream failure only retry a verified short clip. Never invoke the unbounded whole-file loader. */
    async batch(maxBytes: number, requireConsent: () => void): Promise<Uint8Array | null> {
      const length = await finalDataBytes();
      if (length > maxBytes) return null;
      const pcm = new Uint8Array(length);
      for (let written = 0; written < length;) {
        requireConsent();
        const block = await read(path, start + written, Math.min(length - written, WAV_BLOCK_BYTES));
        if (!block.byteLength) throw new Error("Truncated microphone recording.");
        pcm.set(block, written);
        written += block.byteLength;
      }
      return pcm;
    },
    async poll(final = false): Promise<Uint8Array> {
      if (!(await locate(final))) return EMPTY;
      if (final) await finalDataBytes();
      const limit = end === undefined ? WAV_BLOCK_BYTES : Math.min(WAV_BLOCK_BYTES, end - offset);
      if (!limit) return EMPTY;
      const bytes = first ?? await read(path, offset, limit);
      first = undefined;
      const count = Math.floor(Math.min(bytes.byteLength, limit) / 4) * 4;
      if (final && !count) throw new Error("Truncated microphone recording.");
      offset += count; // A partial last sample is picked up intact by the next range.
      return bytes.subarray(0, count);
    },
  };
}
