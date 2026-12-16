// The composer's dictation pipeline, also used by the preview annotation editor.
import { canCaptureAudio, discardRecording, startCapture } from "../../desktop/audioCapture";
import { serverEnvironment } from "../../pages/settings/settingsState";
import { readSetting } from "../../pages/settings/settingsSync";
import { serializeAudioChoice } from "../../pages/settings/voice/speech";
import { speechStreamEncoding, speechStreamUrl, transcribeCloudSpeechPcm, transcribeSpeechPcm } from "../../pages/settings/voice/voiceApi";
import { audioGrant, correctionCue, projectCustomWords, speechCustomWords, speechLanguage, voiceMicrophone } from "../../pages/settings/voice/voiceState";
import { backendUrl } from "../../store";
import type { DictationDeps, RecorderLike } from "./dictation";
import { nativeReadFileRange, openSpeechStream, SPEECH_STREAM_PATH, type SocketLike } from "./liveSpeech";

export type SharedDictationDeps = Omit<DictationDeps, "prompt" | "caret" | "insert">;

let shared: SharedDictationDeps | null = null;

export function registerSharedDictation(deps: SharedDictationDeps): void { shared = deps; }
export function sharedDictationDeps(): SharedDictationDeps | null { return shared; }

/** Bind each recording (including a short batch retry) to the exact grant, environment and options it started with. */
export function nativeDictationRecorder(): RecorderLike | null {
  const grant = audioGrant();
  if (!grant || !canCaptureAudio()) return null;
  const { destination } = grant;
  const consent = serializeAudioChoice(grant);
  const backend = backendUrl();
  const canSend = () => backendUrl() === backend && serverEnvironment()?.environmentId === destination.environmentId
    && serializeAudioChoice(audioGrant()) === consent;
  const deviceId = voiceMicrophone() || null;
  const streaming = readSetting("speechStreaming", "client") !== false;
  const cue = correctionCue();
  const options = {
    speechLanguage: speechLanguage(), speechTranslateToEnglish: readSetting("speechTranslateToEnglish", "client") === true,
    speechCustomWords: [...speechCustomWords(), ...projectCustomWords()], speechRemoveFillerWords: readSetting("speechRemoveFillerWords", "client") !== false,
    speechSilenceFiltering: readSetting("speechSilenceFiltering", "client") !== false, ...(cue ? { speechCorrectionWord: cue } : {}),
  };
  return {
    available: canCaptureAudio,
    canSend,
    start: (input) => startCapture({ ...input, deviceId }),
    discard: discardRecording,
    transcribe: (pcm, signal) => {
      if (signal.aborted || !canSend()) throw new Error("Voice consent was revoked.");
      if (destination.kind === "cloud") return transcribeCloudSpeechPcm(destination.provider, pcm, options, destination.provider === "openrouter" ? destination.model : undefined, signal);
      return transcribeSpeechPcm(pcm, options, signal);
    },
    // Old hosts have no bounded file reader. They and cloud grants use the short Float32 batch path only.
    readFileRange: destination.kind === "environment" ? nativeReadFileRange() : null,
    live: async (onText, onError, signal) => {
      const allowed = () => !signal.aborted && canSend();
      if (destination.kind !== "environment" || !allowed()) return null;
      const audioEncoding = await speechStreamEncoding(streaming, signal);
      if (!audioEncoding || !allowed()) return null;
      const url = await speechStreamUrl(SPEECH_STREAM_PATH, signal);
      if (!allowed()) return null;
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      return openSpeechStream({ socket: socket as unknown as SocketLike, options, audioEncoding, canSend: allowed, onText, onError });
    },
  };
}
