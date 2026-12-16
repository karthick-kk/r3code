import { expect, test } from "nsh/test";
import { createDictation, type RecorderLike } from "./dictation";
import { followWav, openSpeechStream, SPEECH_STREAM_MAX_CHUNK_BYTES, wavDataStart, type SocketLike } from "./liveSpeech";
import { configureVoiceApi, speechStreamEncoding, transcribeCloudSpeechPcm, transcribeSpeechPcm } from "../../pages/settings/voice/voiceApi";

function fakeSocket() {
  const listeners: Record<string, ((event?: { data: unknown }) => void)[]> = {};
  const sent: (string | Uint8Array)[] = [];
  const socket: SocketLike = {
    send: (data) => sent.push(data), close: () => {},
    addEventListener: (event: string, listener: (event?: { data: unknown }) => void) => { (listeners[event] ??= []).push(listener); },
  } as SocketLike;
  const emit = (event: string, data?: unknown) => (listeners[event] ?? []).forEach((listener) => listener(data === undefined ? undefined : { data }));
  return { socket, sent, emit };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test("only supported streaming environments explicitly advertising PCM16 negotiate it", async () => {
  let status: unknown;
  configureVoiceApi({ request: async (method, path) => {
    if (method !== "GET" || path !== "/api/voice/status") throw new Error("unexpected voice request");
    return status;
  } });
  const modern = { supported: true, supportsStreaming: true, supportsBufferedStreaming: true, supportsStreamPcm16: true };
  status = modern;
  expect(await speechStreamEncoding(true)).toBe("pcm16");
  expect(await speechStreamEncoding(false)).toBe(null);
  status = { ...modern, supportsStreaming: false };
  expect(await speechStreamEncoding(true)).toBe("pcm16");
  status = { supported: true, supportsStreaming: true };
  expect(await speechStreamEncoding(true)).toBe("float32");
  status = { ...modern, supportsStreamPcm16: "true" };
  expect(await speechStreamEncoding(true)).toBe("float32");
  for (status of [null, { ...modern, supported: false }, { ...modern, state: "missing-model" }, { supported: true, supportsStreamPcm16: true }]) {
    expect(await speechStreamEncoding(true)).toBe(null);
  }
});

test("short environment and cloud batches still use Float32 and the selected provider model, never a stream ticket", async () => {
  const calls: string[] = [];
  const audio: number[][] = [];
  configureVoiceApi({ request: async (method, path, body) => {
    calls.push(`${method} ${path}`);
    if (!(body instanceof Uint8Array)) throw new Error("expected PCM request");
    const length = new DataView(body.buffer, body.byteOffset).getUint32(0, true);
    audio.push([...body.subarray(4 + length)]);
    return { text: "batch" };
  } });
  const options = { speechLanguage: "auto", speechTranslateToEnglish: false, speechCustomWords: [], speechRemoveFillerWords: true, speechSilenceFiltering: true };
  const pcm = new Uint8Array(new Float32Array([-1, 0.25, 1]).buffer);
  expect(await transcribeSpeechPcm(pcm, options)).toBe("batch");
  expect(await transcribeCloudSpeechPcm("openrouter", pcm, options, "audio/model")).toBe("batch");
  expect(calls).toEqual(["POST /api/voice/transcribe", "POST /api/voice/cloud/openrouter/transcribe?model=audio%2Fmodel"]);
  expect(audio).toEqual([[...pcm], [...pcm]]);
});

test("the stream starts, sends at most two chunks in flight, shows each update and ends with the final text", async () => {
  const { socket, sent, emit } = fakeSocket();
  const texts: string[] = [];
  const stream = openSpeechStream({ socket, options: { speechLanguage: "auto" }, canSend: () => true, onText: (text) => texts.push(`${text.committed}|${text.tentative}`), onError: () => {} });
  emit("open");
  expect(JSON.parse(sent[0] as string)).toEqual({ type: "start", options: { speechLanguage: "auto" } });
  const drained = stream.feed(new Uint8Array(SPEECH_STREAM_MAX_CHUNK_BYTES * 3));
  emit("message", JSON.stringify({ type: "ready" }));
  expect(sent.length).toBe(3);
  const final = stream.finish();
  emit("message", JSON.stringify({ type: "update", revision: 0, text: { committed: "hello", tentative: " wor" } }));
  await drained;
  expect(sent.length).toBe(5);
  expect(texts).toEqual(["hello| wor"]);
  expect(JSON.parse(sent[4] as string)).toEqual({ type: "finish" });
  emit("message", JSON.stringify({ type: "update", revision: 1, text: null }));
  emit("message", JSON.stringify({ type: "update", revision: 2, text: { committed: "hello world", tentative: "" } }));
  emit("message", JSON.stringify({ type: "finished", text: "hello world" }));
  expect(await final).toBe("hello world");
});

test("PCM16 is clipped, rounded and little endian; revoking consent or cancelling releases a blocked producer", async () => {
  for (const action of ["cancel", "revoke"]) {
    const { socket, sent, emit } = fakeSocket();
    let allowed = true;
    const errors: string[] = [];
    const stream = openSpeechStream({ socket, options: {}, audioEncoding: "pcm16", partialText: false,
      canSend: () => allowed, onText: () => errors.push("late preview"), onError: (error) => errors.push(error.message) });
    emit("open");
    expect(JSON.parse(sent[0] as string)).toEqual({ type: "start", options: {}, audioEncoding: "pcm16", partialText: false });
    emit("message", '{"type":"ready"}');
    const samples = new Uint8Array(26).subarray(2);
    samples.set(new Uint8Array(new Float32Array([-2, -0.5, 0, 0.5, 1, 2]).buffer));
    stream.feed(samples);
    expect([...(sent[1] as Uint8Array)]).toEqual([0, 128, 0, 192, 0, 0, 0, 64, 255, 127, 255, 127]);
    stream.feed(samples);
    const blocked = stream.feed(samples);
    if (action === "cancel") stream.cancel(); else allowed = false;
    emit("message", '{"type":"update","revision":1,"text":{"committed":"late","tentative":""}}');
    await blocked;
    expect(sent.length).toBe(3);
    expect(errors).toEqual(action === "cancel" ? [] : ["Voice consent was revoked."]);
    expect(await stream.finish().then(() => false, () => true)).toBe(true);
  }
});

function header(dataBytes: number) {
  // fmt followed by an odd FLLR chunk and its padding; audio starts at 54, not a Float32-aligned address.
  const bytes = new Uint8Array(54);
  const view = new DataView(bytes.buffer);
  const chunk = (offset: number, id: string, length: number) => {
    bytes.set(new TextEncoder().encode(id), offset);
    view.setUint32(offset + 4, length, true);
  };
  chunk(0, "RIFF", 46 + dataBytes);
  bytes.set(new TextEncoder().encode("WAVE"), 8);
  chunk(12, "fmt ", 16);
  chunk(36, "FLLR", 1);
  chunk(46, "data", dataBytes);
  return bytes;
}

test("a growing WAV is followed from its data chunk, whole samples only, up to the patched length", async () => {
  let file = header(0).slice(0, 37);
  const offsets: number[] = [];
  const follower = followWav("x.wav", async (_, offset, length) => { offsets.push(offset); return file.slice(offset, offset + length); });
  expect((await follower.poll()).length).toBe(0);
  file = new Uint8Array([...header(0), 1, 2, 3, 4, 5, 6]);
  expect(wavDataStart(file)).toBe(54);
  expect([...await follower.poll()]).toEqual([1, 2, 3, 4]);
  file = new Uint8Array([...file, 7, 8]);
  expect([...await follower.poll()]).toEqual([5, 6, 7, 8]);
  expect((await follower.poll()).byteLength).toBe(0);
  file = new Uint8Array([...file, 9, 10, 11, 12, 99, 99, 99, 99]);
  file.set(header(12));
  expect([...await follower.poll(true)]).toEqual([9, 10, 11, 12]);
  expect((await follower.poll(true)).byteLength).toBe(0);
  expect(offsets).toEqual([0, 0, 58, 62, 50, 62]);
});

test("six minutes of native WAV: serialize a pending live poll, drain all bounded ranges under backpressure and insert once", async () => {
  const { socket, emit } = fakeSocket();
  const total = 360 * 16_000 * 4;
  const dataStart = header(total).length;
  let readThrough = 0, reads = 0, largest = 0, outOfOrder = 0, wholeReads = 0, batches = 0, discarded = 0;
  let maxSeconds = 0, bytesSent = 0, maxFrame = 0, frames = 0, updates = 0, outstanding = 0, finishCount = 0;
  let firstSample = 0, lastSample = 0;
  let stopped = false, acknowledge = false;
  let reading!: () => void, blocked!: () => void, release!: () => void;
  const pollStarted = new Promise<void>((resolve) => { reading = resolve; });
  const windowFull = new Promise<void>((resolve) => { blocked = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const inserted: string[] = [];
  const ack = () => emit("message", JSON.stringify({ type: "update", revision: ++updates, text: updates === 1 ? { committed: "live", tentative: " wo" } : null }));
  socket.send = (data) => {
    if (typeof data === "string") {
      if (JSON.parse(data).type === "finish") {
        finishCount++;
        void Promise.resolve().then(() => emit("message", '{"type":"finished","text":"live words"}'));
      }
      return;
    }
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (!frames) firstSample = view.getInt16(0, true);
    lastSample = view.getInt16(data.length - 2, true);
    bytesSent += data.byteLength;
    maxFrame = Math.max(maxFrame, data.byteLength);
    outstanding = Math.max(outstanding, ++frames - updates);
    if (frames === 2) blocked();
    if (acknowledge) void Promise.resolve().then(ack);
  };
  const recorder: RecorderLike = {
    available: () => true,
    start: async (options) => {
      maxSeconds = options.maxSeconds;
      options.onStart();
      options.onLevel(0.5, 360);
      const path = "synthetic.wav";
      let complete!: () => void;
      const done = new Promise<void>((resolve) => { complete = resolve; }).then(() => ({
        path, seconds: 360, pcm: async () => { wholeReads++; return new Uint8Array(); },
      }));
      return { path, done, stop: async () => { stopped = true; complete(); } };
    },
    transcribe: async () => { batches++; return "batch"; },
    discard: () => { discarded++; },
    readFileRange: async (_, offset, length) => {
      reads++;
      largest = Math.max(largest, length);
      if (offset === dataStart - 4) return header(total).slice(offset, offset + length);
      if (offset !== readThrough) outOfOrder++;
      const size = Math.min(length, (stopped ? dataStart + total : dataStart + 64_003) - offset);
      const bytes = new Uint8Array(size);
      if (offset === 0) {
        bytes.set(header(0));
        new DataView(bytes.buffer).setFloat32(dataStart, -1, true);
        reading();
        await pending;
      }
      readThrough = offset + size - ((offset + size - dataStart) % 4);
      if (readThrough === dataStart + total) new DataView(bytes.buffer).setFloat32(size - 4, 1, true);
      return bytes;
    },
    live: async (onText, onError) => {
      const stream = openSpeechStream({ socket, options: {}, audioEncoding: "pcm16", canSend: () => true, onText, onError });
      emit("open");
      emit("message", '{"type":"ready"}');
      return stream;
    },
  };
  const dictation = createDictation({
    speech: { available: async () => false, start: () => { throw new Error("no recognizer"); } }, recorder,
    choice: () => "granted", language: () => "auto", removeFillers: () => false,
    threadId: () => "t1", prompt: () => "", caret: () => 0, insert: (text) => inserted.push(text), openSetup: () => {},
  });
  const run = dictation.start();
  try {
    await pollStarted;
    expect(reads).toBe(1);
    dictation.confirm();
    await tick();
    expect(reads).toBe(1);
    release();
    await windowFull;
    await tick();
    expect(frames).toBe(2);
    expect(readThrough < 4 * 128_000).toBe(true);
    expect(finishCount).toBe(0);
    acknowledge = true;
    ack();
    expect(dictation.preview()).toEqual({ committed: "live", tentative: " wo" });
    ack();
    await run;
    expect(maxSeconds >= 360).toBe(true);
    expect(largest <= 1024 * 1024 && reads > 20).toBe(true);
    expect([readThrough, outOfOrder]).toEqual([dataStart + total, 0]);
    expect([firstSample, lastSample, bytesSent]).toEqual([-32768, 32767, total / 2]);
    expect([maxFrame, outstanding, finishCount]).toEqual([64_000, 2, 1]);
    expect([wholeReads, batches, discarded]).toEqual([0, 0, 1]);
    expect(inserted).toEqual(["live words"]);
    expect(dictation.preview()).toBe(null);
    expect(dictation.state().phase).toBe("idle");
  } finally { release(); dictation.cancel(); }
});
