import { expect, test } from "nsh/test";
import { createDictation } from "./dictation";
import type { RecorderLike } from "./dictation";

const noSpeech = { available: async () => true, start: () => { throw new Error("the system recognizer should not run"); } };

test("with a recorder, dictation records, sends the clip to the destination and inserts the transcript", async () => {
  let stopRecording: () => void = () => {};
  const sent: Uint8Array[] = [];
  const recorder: RecorderLike = {
    available: () => true,
    start: async (options) => {
      options.onStart();
      options.onLevel(0.5, 1);
      const done = new Promise<{ path: string; pcm: () => Promise<Uint8Array> }>((resolve) => { stopRecording = () => resolve({ path: "/tmp/a.wav", pcm: async () => new Uint8Array([1, 2]) }); });
      return { stop: async () => stopRecording(), done };
    },
    transcribe: async (pcm) => { sent.push(pcm); return "hello um world"; },
    discard: () => {},
  };
  let prompt = "say";
  const dictation = createDictation({
    speech: noSpeech as never, recorder, choice: () => "granted", language: () => "auto", removeFillers: () => true,
    threadId: () => "t1", prompt: () => prompt, caret: () => prompt.length, insert: (text) => { prompt = text; }, openSetup: () => {},
  });
  const started = dictation.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(dictation.state().phase).toBe("recording");
  expect(dictation.level?.()).toBe(0.5);
  dictation.confirm();
  await started;
  expect(sent.length).toBe(1);
  expect(prompt).toBe("say hello world");
  expect(dictation.state().phase).toBe("idle");
});

test("a failed transcription offers to record again; cancel discards the recording", async () => {
  let resolveDone: (value: { path: string; pcm: () => Promise<Uint8Array> }) => void = () => {};
  const discarded: string[] = [];
  const recorder: RecorderLike = {
    available: () => true,
    start: async (options) => { options.onStart(); return { stop: async () => resolveDone({ path: "/tmp/b.wav", pcm: async () => new Uint8Array() }), done: new Promise((resolve) => { resolveDone = resolve; }) }; },
    transcribe: async () => { throw new Error("down"); },
    discard: (path) => discarded.push(path),
  };
  const dictation = createDictation({
    speech: noSpeech as never, recorder, choice: () => "granted", language: () => "auto", removeFillers: () => false,
    threadId: () => "t1", prompt: () => "", caret: () => 0, insert: () => {}, openSetup: () => {},
  });
  const first = dictation.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  dictation.confirm();
  await first;
  expect([dictation.state().phase, dictation.state().error, dictation.state().errorAction]).toEqual(["error", "Could not transcribe this recording.", "retry"]);
  dictation.cancel();
  const second = dictation.start();
  await new Promise((resolve) => setTimeout(resolve, 0));
  dictation.cancel();
  await second;
  expect(dictation.state().phase).toBe("idle");
  expect(discarded).toEqual(["/tmp/b.wav", "/tmp/b.wav"]);
});

test("every reference voice error has its short label and action", async () => {
  const { voiceErrorActionLabel, voiceErrorLabel } = await import("./dictation");
  expect(voiceErrorLabel("The microphone disconnected.")).toBe("Microphone disconnected");
  expect(voiceErrorLabel("Voice transcription is still finishing. Try again shortly.")).toBe("Transcription still busy");
  expect(voiceErrorLabel("something else")).toBe("Voice input failed");
  expect(voiceErrorActionLabel("Could not transcribe this recording.", "retry")).toBe("Retry transcription");
  expect(voiceErrorActionLabel("No speech was detected.", "retry")).toBe("Record again");
  expect(voiceErrorActionLabel(null, "settings")).toBe("Open voice settings");
});

function simulatedRecorder(config: { seconds?: number; bytes?: number; encoding?: "pcm16" | "float32"; fail?: boolean; noRanges?: boolean } = {}) {
  const log = { maxSeconds: 0, live: 0, whole: 0, batch: 0, discard: 0, sent: 0, inserted: "", granted: true };
  const file = new Uint8Array(48);
  file.set([100, 97, 116, 97], 36);
  new DataView(file.buffer).setUint32(40, config.bytes ?? 4, true);
  file.set([1, 2, 3, 4], 44);
  const recorder: RecorderLike = {
    available: () => true,
    canSend: () => log.granted,
    start: async (input) => {
      log.maxSeconds = input.maxSeconds;
      input.onStart();
      const path = "simulated.wav";
      const done = Promise.resolve({ path, seconds: config.seconds, pcm: async () => { log.whole++; return file.slice(44); } });
      return { path, stop: async () => {}, done };
    },
    discard: () => { log.discard++; },
    readFileRange: config.noRanges ? null : async (_, offset, length) => file.slice(offset, offset + length),
    live: async (_, onError) => {
      log.live++;
      return {
        audioEncoding: config.encoding ?? "pcm16",
        feed: (pcm) => { log.sent += pcm.length; if (config.fail) onError(new Error("connection closed")); },
        finish: async () => "live",
        cancel: () => {},
      };
    },
    transcribe: async (pcm) => { log.batch++; return `batch ${pcm.length}`; },
  };
  const dictation = createDictation({
    speech: noSpeech, recorder, choice: () => "granted", language: () => "auto", removeFillers: () => false,
    threadId: () => "t1", prompt: () => "", caret: () => 0, insert: (text) => { log.inserted = text; }, openSetup: () => {},
  });
  return { recorder, dictation, log };
}

test("older hosts, legacy streaming servers and unavailable streams keep the five-minute capture limit", async () => {
  const old = simulatedRecorder({ noRanges: true });
  await old.dictation.start();
  expect(old.log).toMatchObject({ maxSeconds: 300, live: 0, whole: 1, batch: 1, inserted: "batch 4" });
  const legacy = simulatedRecorder({ encoding: "float32" });
  await legacy.dictation.start();
  expect(legacy.log).toMatchObject({ maxSeconds: 300, live: 1, sent: 4, whole: 0, batch: 0, inserted: "live" });
  const unavailable = simulatedRecorder();
  unavailable.recorder.live = async () => { throw new Error("no ticket"); };
  await unavailable.dictation.start();
  expect(unavailable.log).toMatchObject({ maxSeconds: 300, whole: 1, batch: 1, inserted: "batch 4" });
});

test("a failed modern stream can retry short audio but never reads a whole long or unverifiable WAV", async () => {
  const short = simulatedRecorder({ fail: true, seconds: 1 });
  await short.dictation.start();
  expect(short.log).toMatchObject({ whole: 0, batch: 1, inserted: "batch 4", discard: 1 });
  for (const config of [{ seconds: 360 }, { bytes: 360 * 64_000 }, { bytes: 0 }]) {
    const { dictation, log } = simulatedRecorder({ ...config, fail: true });
    await dictation.start();
    expect(log.maxSeconds >= 360).toBe(true);
    expect(log).toMatchObject({ whole: 0, batch: 0, inserted: "", discard: 1 });
    expect(dictation.state().phase).toBe("error");
  }
});

test("cancellation during negotiation aborts before opening the recorder", async () => {
  const { recorder, dictation, log } = simulatedRecorder();
  let cancelled = false;
  recorder.live = (_, __, signal) => new Promise((resolve) => {
    signal.addEventListener("abort", () => { cancelled = true; resolve(null); });
  });
  const run = dictation.start();
  dictation.cancel();
  await run;
  expect(cancelled).toBe(true);
  expect(log.maxSeconds).toBe(0);
  expect(dictation.state().phase).toBe("idle");
});

test("a changed grant between capture and upload sends nothing, including on batch fallback", async () => {
  for (const noRanges of [true, false]) {
    const { recorder, dictation, log } = simulatedRecorder({ noRanges });
    const start = recorder.start;
    recorder.start = async (options) => {
      const capture = await start(options);
      log.granted = false;
      return capture;
    };
    await dictation.start();
    expect(log).toMatchObject({ whole: 0, sent: 0, batch: 0, inserted: "", discard: 1 });
    expect(dictation.state().phase).toBe("error");
  }
});

test("cancel during a pending tail range cannot feed audio or fall back to batch", async () => {
  const { recorder, dictation, log } = simulatedRecorder();
  const read = recorder.readFileRange!;
  let release!: () => void;
  let reading!: () => void;
  const waiting = new Promise<void>((resolve) => { reading = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  recorder.readFileRange = async (...args) => { reading(); await gate; return read(...args); };
  const run = dictation.start();
  await waiting;
  dictation.cancel();
  release();
  await run;
  expect(log).toMatchObject({ sent: 0, whole: 0, batch: 0, inserted: "", discard: 1 });
  expect(dictation.state().phase).toBe("idle");
});

test("a disconnect after five minutes stops capture immediately and discards without batch", async () => {
  const { recorder, dictation, log } = simulatedRecorder();
  let disconnect!: (error: Error) => void;
  let stopCount = 0;
  const live = recorder.live!;
  recorder.live = (text, fail, signal) => { disconnect = fail; return live(text, fail, signal); };
  recorder.start = async ({ onStart, onLevel }) => {
    onStart();
    onLevel(0.2, 350);
    const path = "long.wav";
    let finish!: () => void;
    const done = new Promise<void>((resolve) => { finish = resolve; }).then(() => ({
      path, seconds: 350, pcm: async () => { log.whole++; return new Uint8Array(); },
    }));
    disconnect(new Error("stream disconnected"));
    return { path, done, stop: async () => { stopCount++; finish(); } };
  };
  await dictation.start();
  expect(stopCount).toBe(1);
  expect(log).toMatchObject({ sent: 0, whole: 0, batch: 0, inserted: "", discard: 1 });
  expect(dictation.state().error).toBe("Voice recording was interrupted.");
});
