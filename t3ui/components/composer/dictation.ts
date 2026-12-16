// Live dictation (client-runtime/voice-input's controller, on NSH's Speech runtime): the Voice settings gate it
// (`voiceAudioChoice`: unset or "off" opens setup / Voice settings, as the reference's first run does) and shape it
// (`speechLanguage`, `speechRemoveFillerWords`). The system recognizer streams a transcript; it shows as the
// reference's "Live transcription" preview and is inserted at the caret when the person finishes. This engine has no
// microphone level and no choice of destination (it recognizes on this computer), so the waveform is activity-driven.
// Where the client can record audio (desktop/audioCapture.ts), dictation records and sends the clip to the destination
// the person chose in Settings > Voice instead, as the reference does; the system recognizer stays for clients without.
import { signal } from "nsh";
import { followWav, type ReadFileRange, type SpeechStreamText } from "./liveSpeech";

export type VoicePhase = "idle" | "preparing" | "recording" | "transcribing" | "error";
export interface VoiceState { phase: VoicePhase; error: string | null; errorAction: "retry" | "settings" | null }
export const IDLE: VoiceState = { phase: "idle", error: null, errorAction: null };

export const MICROPHONE_PERMISSION_ERROR = "Microphone access is required for voice input. Allow access in your browser or system settings and try again.";

/** VOICE_ERROR_LABELS: the short text the error pill shows; the full message is its tooltip. */
const ERROR_LABELS: Record<string, string> = {
  [MICROPHONE_PERMISSION_ERROR]: "Microphone access needed",
  "Microphone access is required for voice input.": "Microphone access needed",
  "This draft is no longer available.": "Draft unavailable",
  "Another voice recording is already active.": "Another recording active",
  "Voice transcription is not available.": "Voice input unavailable",
  "Voice transcription is still finishing. Try again shortly.": "Transcription still busy",
  "Voice transcription is not available for this language.": "Language unsupported",
  "Could not prepare voice transcription.": "Couldn’t prepare dictation",
  "Could not start voice recording.": "Couldn’t start recording",
  "Voice recording was interrupted.": "Recording interrupted",
  "Could not finish voice recording.": "Couldn’t finish recording",
  "Could not transcribe this recording.": "Transcription failed",
  "Voice transcription on this environment failed.": "Transcription failed",
  "The draft changed while voice input was running. The transcript was not added.": "Draft changed",
  "No speech was detected.": "No speech detected",
  "Microphone processing failed.": "Microphone processing failed",
  "The microphone disconnected.": "Microphone disconnected",
};

/** VoiceInputErrorPill's action label: settings, a retried transcription, or recording again. */
export function voiceErrorActionLabel(error: string | null, action: "retry" | "settings" | null): string {
  if (action === "settings") return "Open voice settings";
  return error === "Could not transcribe this recording." || error === "Voice transcription on this environment failed." ? "Retry transcription" : "Record again";
}
export const voiceErrorLabel = (error: string | null) => (error && ERROR_LABELS[error]) || "Voice input failed";

export type SpeechErrorCode = "not-allowed" | "no-speech" | "audio-capture" | "network" | "language-not-supported" | "unavailable" | "failed";
export function speechError(code: SpeechErrorCode): { error: string; errorAction: "retry" | "settings" } {
  switch (code) {
    case "not-allowed": return { error: MICROPHONE_PERMISSION_ERROR, errorAction: "settings" };
    case "no-speech": return { error: "No speech was detected.", errorAction: "retry" };
    case "audio-capture": return { error: "Could not start voice recording.", errorAction: "retry" };
    case "language-not-supported": return { error: "Voice transcription is not available for this language.", errorAction: "settings" };
    case "unavailable": return { error: "Voice transcription is not available.", errorAction: "settings" };
    default: return { error: "Could not transcribe this recording.", errorAction: "retry" };
  }
}

/** The `speechRemoveFillerWords` switch: "um", "uh", "er", "erm" and "hmm" go, with the comma that followed them. */
export function removeFillerWords(text: string): string {
  return text.replace(/\b(?:um+|uh+|erm?|hmm+)\b[,.]?\s*/gi, "").replace(/\s{2,}/g, " ").replace(/\s+([,.!?])/g, "$1").trim();
}

/** The prompt with `transcript` inserted at `caret`, spaced from its neighbours. */
export function insertTranscript(prompt: string, caret: number, transcript: string): { text: string; caret: number } {
  const at = Math.max(0, Math.min(prompt.length, caret));
  const before = prompt.slice(0, at);
  const after = prompt.slice(at);
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const trail = after.length > 0 && !/^\s/.test(after) ? " " : "";
  const inserted = `${lead}${transcript}${trail}`;
  return { text: before + inserted + after, caret: before.length + lead.length + transcript.length + trail.length };
}

/** `speechLanguage` as the recognizer's tag: "auto" (and nothing) leave it to the system. */
export const recognizerLanguage = (setting: string): string | null => (setting && setting !== "auto" ? setting : null);

interface SessionLike {
  on(event: "start", listener: () => void): () => void;
  on(event: "result", listener: (result: { text: string; isFinal: boolean }) => void): () => void;
  on(event: "end", listener: (end: { text: string; error?: SpeechErrorCode | null }) => void): () => void;
  stop(): void;
  abort(): void;
}
export interface SpeechLike { available(): Promise<boolean>; start(options?: { lang?: string | null; interim?: boolean | null } | null): SessionLike }

interface Recording { path: string; seconds?: number; pcm: () => Promise<Uint8Array> }
interface Capture { stop: () => Promise<void>; done: Promise<Recording>; path?: string }

/** VoiceRecorder + the granted destination's transcriber. Only environment grants on range-capable hosts stream. */
export interface RecorderLike {
  available(): boolean;
  canSend?: () => boolean;
  start(options: { maxSeconds: number; onStart: () => void; onLevel: (level: number, seconds: number) => void }): Promise<Capture>;
  transcribe(pcm: Uint8Array, signal: AbortSignal): Promise<string>;
  readFileRange?: ReadFileRange | null;
  live?: (onText: (text: SpeechStreamText) => void, onError: (error: Error) => void, signal: AbortSignal) => Promise<LiveStream | null>;
  discard(path: string): void;
}

export interface LiveStream {
  audioEncoding: "pcm16" | "float32";
  feed: (pcm: Uint8Array) => void | Promise<void>;
  finish: () => Promise<string>;
  cancel: () => void;
}

/** The HTTP upload limit still applies to cloud, older hosts and older environments. */
export const VOICE_RECORDING_LIMIT_SECONDS = 5 * 60;
const MAX_BATCH_BYTES = 16_000 * 4 * VOICE_RECORDING_LIMIT_SECONDS;
// The native recorders need a finite stop time. At 64,000 bytes/s this stays below RIFF's 32-bit size ceiling.
const MAX_WAV_SECONDS = 18 * 60 * 60;

export interface DictationDeps {
  speech: SpeechLike;
  /** Present on a client that can record audio: dictation goes to the person's chosen destination, as the reference's;
   * the system recognizer is used only without it. */
  recorder?: RecorderLike | (() => RecorderLike | null);
  /** `voiceAudioChoice`: whether the person allowed dictation (a grant), turned it off, or never chose. */
  choice: () => "granted" | "off" | "unset";
  language: () => string;
  removeFillers: () => boolean;
  threadId: () => string | undefined;
  prompt: () => string;
  caret: () => number;
  /** Writes the new prompt and caret into the composer. */
  insert: (text: string, caret: number) => void;
  /** First run, or dictation off: Settings > Voice. */
  openSetup: () => void;
}

export interface Dictation {
  state: () => VoiceState;
  /** The transcript so far, committed (final) and tentative. */
  preview: () => { committed: string; tentative: string } | null;
  start(): Promise<void>;
  /** Finish: the recognizer completes what it heard and the transcript is inserted. */
  confirm(): void;
  cancel(): void;
  /** Bumps on every transcript change (the waveform's activity), or every level report while recording audio. */
  activity: () => number;
  /** The microphone's input level 0..1 while recording audio (0 with the system recognizer, which reports none). */
  level?: () => number;
}

/** Test seam: a fixture forces a phase (recording, with a live transcript) without a microphone. */
let dictationFactory: ((deps: DictationDeps) => Dictation) | null = null;
export function setDictationFactoryForTest(factory: ((deps: DictationDeps) => Dictation) | null) { dictationFactory = factory; }
export function makeDictation(deps: DictationDeps): Dictation { return dictationFactory ? dictationFactory(deps) : createDictation(deps); }

export function createDictation(deps: DictationDeps): Dictation {
  const state = signal<VoiceState>(IDLE);
  const preview = signal<{ committed: string; tentative: string } | null>(null);
  const activity = signal(0);
  let session: SessionLike | null = null;
  let startedFor: string | undefined;
  let discard = false;
  let startedCaret = 0;
  const fail = (error: string, errorAction: "retry" | "settings" | null) => { state.set({ phase: "error", error, errorAction }); preview.set(null); session = null; };
  let capture: { stop: () => void; cancel: () => void } | null = null;
  let level = 0;
  const recordToDestination = async (recorder: RecorderLike, thread: string) => {
    const caret = deps.caret();
    const controller = new AbortController();
    const { signal } = controller;
    let started: Capture | undefined;
    let recording: Recording | undefined;
    let stream: LiveStream | null = null;
    let streamFailed = false;
    let elapsed = 0;
    let shortDeadline = 0;
    let shortStop: ReturnType<typeof setTimeout> | undefined;
    let stopRequested = false;
    let stopSent = false;
    let pumping: ReturnType<typeof setInterval> | undefined;
    let pending: Promise<void> | undefined;
    const stopPumping = () => {
      if (pumping !== undefined) clearInterval(pumping);
      if (shortStop !== undefined) clearTimeout(shortStop);
    };
    const stop = () => {
      stopRequested = true;
      if (!started || stopSent || recording) return;
      stopSent = true;
      void started.stop().catch(() => { stopSent = false; }); // Retry on the next level report.
    };
    const cancel = () => { controller.abort(); stopPumping(); stream?.cancel(); stop(); };
    const current = { stop, cancel };
    capture = current;
    const allowed = () => !signal.aborted && deps.choice() === "granted" && (recorder.canSend?.() ?? true);
    const requireConsent = () => { if (!allowed()) throw new Error("Voice consent was revoked."); };
    const streamError = () => {
      if (streamFailed || signal.aborted) return;
      streamFailed = true;
      stopPumping();
      stream?.cancel();
      preview.set(null);
      // Restore the batch deadline if a long stream disconnects, even if the level file stops updating.
      if (shortDeadline && !recording) {
        const remaining = shortDeadline - Date.now();
        if (!allowed() || elapsed >= VOICE_RECORDING_LIMIT_SECONDS || remaining <= 0) stop();
        else shortStop = setTimeout(stop, remaining);
      }
    };
    try {
      requireConsent();
      const read = recorder.readFileRange;
      if (read && recorder.live) {
        // Decide the capture limit before starting either native recorder. A failed probe/ticket stays short.
        try {
          stream = await recorder.live((text) => {
            if (streamFailed || !allowed()) return;
            activity.update((count) => count + 1);
            preview.set(text);
          }, streamError, signal);
        } catch { stream = null; }
        requireConsent();
      }
      const longStream = !!read && !streamFailed && stream?.audioEncoding === "pcm16";
      if (longStream) shortDeadline = Date.now() + VOICE_RECORDING_LIMIT_SECONDS * 1000;
      started = await recorder.start({
        maxSeconds: longStream ? MAX_WAV_SECONDS : VOICE_RECORDING_LIMIT_SECONDS,
        onStart: () => { if (!stopRequested && allowed()) state.set({ phase: "recording", error: null, errorAction: null }); },
        onLevel: (next, seconds) => {
          elapsed = Math.max(elapsed, seconds);
          if (!allowed()) { streamError(); stop(); return; }
          if (stopRequested || (streamFailed && seconds >= VOICE_RECORDING_LIMIT_SECONDS)) { stop(); return; }
          level = next;
          activity.update((count) => count + 1);
        },
      });
      if (stopRequested || !allowed()) stop();
      const follower = stream && started.path && read ? followWav(started.path, read) : null;
      const pump = async (final: boolean) => {
        if (!stream || !follower || streamFailed || !allowed()) return false;
        const pcm = await follower.poll(final);
        if (!pcm.byteLength || streamFailed || !allowed()) return false;
        await stream.feed(pcm);
        return true;
      };
      if (stream && !follower) streamError();
      if (follower && !streamFailed && allowed()) {
        pumping = setInterval(() => {
          if (!allowed()) { streamError(); stop(); return; }
          if (!pending) pending = pump(false).then(() => {}, streamError).finally(() => { pending = undefined; });
        }, 250);
      }
      recording = await started.done;
      stopPumping();
      if (signal.aborted) return;
      state.set({ phase: "transcribing", error: null, errorAction: null });
      // The last live read may still own the cursor or be waiting for the two-frame window.
      await pending;
      requireConsent();
      let text: string | undefined;
      if (stream && follower && !streamFailed) {
        try {
          // Cached reads and quick acknowledgements may all resolve in one JS turn. Yield to the UI and cancel.
          let yieldedAt = Date.now();
          while (await pump(true)) {
            if (Date.now() - yieldedAt >= 16) {
              await new Promise<void>((resolve) => setTimeout(resolve, 0));
              yieldedAt = Date.now();
            }
          }
          requireConsent();
          if (!streamFailed) text = await stream.finish();
        } catch { streamError(); }
      }
      if (text === undefined) {
        requireConsent();
        // A failed stream cannot become an unbounded batch read, even when the recorder reports no duration.
        const seconds = Math.max(elapsed, recording.seconds ?? 0);
        let pcm: Uint8Array | null = null;
        if (stream) {
          if (follower && seconds <= VOICE_RECORDING_LIMIT_SECONDS) pcm = await follower.batch(MAX_BATCH_BYTES, requireConsent);
        } else if (seconds <= VOICE_RECORDING_LIMIT_SECONDS + 1) {
          // Allow one final buffer from a native recorder started with the short deadline.
          pcm = await recording.pcm();
        }
        requireConsent();
        if (!pcm) { fail("Voice recording was interrupted.", "retry"); return; }
        text = await recorder.transcribe(pcm.subarray(0, MAX_BATCH_BYTES), signal);
      }
      requireConsent();
      text = text.trim();
      if (deps.removeFillers()) text = removeFillerWords(text);
      if (!text) { fail("No speech was detected.", "retry"); return; }
      if (deps.threadId() !== thread) { fail("This draft is no longer available.", null); return; }
      const result = insertTranscript(deps.prompt(), Math.min(deps.caret(), deps.prompt().length) || caret, text);
      deps.insert(result.text, result.caret);
      state.set(IDLE);
    } catch (cause) {
      if (signal.aborted) return;
      const code = (cause as { code?: string } | null)?.code;
      if (!allowed()) fail("Voice transcription is not available.", "settings");
      else if (recording) fail("Could not transcribe this recording.", "retry");
      else if (code === "no-speech") fail("No speech was detected.", "retry");
      else if (code === "not-allowed" || code === "ERR_ACCESS_DENIED") fail(MICROPHONE_PERMISSION_ERROR, "settings");
      else fail("Could not start voice recording.", "retry");
    } finally {
      controller.abort();
      stopPumping();
      stream?.cancel();
      const path = recording?.path ?? started?.path;
      if (path) recorder.discard(path);
      if (capture === current) { capture = null; preview.set(null); }
    }
  };

  return {
    state: () => state(), preview: () => preview(), activity: () => activity(),
    async start() {
      if (state().phase !== "idle" && state().phase !== "error") return;
      if (deps.choice() !== "granted") { state.set(IDLE); deps.openSetup(); return; }
      const thread = deps.threadId();
      if (!thread) { fail("This draft is no longer available.", null); return; }
      state.set({ phase: "preparing", error: null, errorAction: null });
      const recorder = typeof deps.recorder === "function" ? deps.recorder() : deps.recorder;
      if (recorder?.available()) { await recordToDestination(recorder, thread); return; }
      let available = false;
      try { available = await deps.speech.available(); } catch { available = false; }
      if (!available) { fail("Voice transcription is not available.", "settings"); return; }
      startedFor = thread; discard = false; startedCaret = deps.caret();
      let opened: SessionLike;
      try { opened = deps.speech.start({ lang: recognizerLanguage(deps.language()), interim: true }); } catch (cause) {
        const denied = typeof cause === "object" && cause !== null && (cause as { code?: string }).code === "ERR_ACCESS_DENIED";
        fail(denied ? MICROPHONE_PERMISSION_ERROR : "Could not start voice recording.", denied ? "settings" : "retry"); return;
      }
      session = opened;
      opened.on("start", () => { if (session === opened) state.set({ phase: "recording", error: null, errorAction: null }); });
      let finalText = "";
      opened.on("result", (result) => {
        if (session !== opened) return;
        activity.update((count) => count + 1);
        // The recognizer reports the whole transcript so far; only its final part is committed.
        if (result.isFinal) { finalText = result.text; preview.set({ committed: result.text, tentative: "" }); }
        else preview.set({ committed: finalText, tentative: result.text.startsWith(finalText) ? result.text.slice(finalText.length) : result.text });
      });
      opened.on("end", (end) => {
        if (session !== opened) return;
        session = null;
        preview.set(null);
        if (discard) { state.set(IDLE); return; }
        if (end.error) { const mapped = speechError(end.error); fail(mapped.error, mapped.errorAction); return; }
        let text = end.text.trim();
        if (deps.removeFillers()) text = removeFillerWords(text);
        if (!text) { fail("No speech was detected.", "retry"); return; }
        if (deps.threadId() !== startedFor) { fail("This draft is no longer available.", null); return; }
        const result = insertTranscript(deps.prompt(), Math.min(deps.caret(), deps.prompt().length) || startedCaret, text);
        deps.insert(result.text, result.caret);
        state.set(IDLE);
      });
    },
    confirm() {
      if (capture && state().phase === "recording") { state.set({ phase: "transcribing", error: null, errorAction: null }); capture.stop(); return; }
      if (session && state().phase === "recording") { state.set({ phase: "transcribing", error: null, errorAction: null }); session.stop(); }
    },
    cancel() {
      if (state().phase === "error") { state.set(IDLE); return; }
      if (capture) { capture.cancel(); capture = null; preview.set(null); state.set(IDLE); return; }
      discard = true;
      if (session) session.abort(); else state.set(IDLE);
    },
    level: () => level,
  };
}
