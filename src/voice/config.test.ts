import { describe, expect, it } from "vitest";
import { DEFAULT_WHISPER_MODEL, resolveSpeechConfig } from "./config";

describe("resolveSpeechConfig", () => {
  it("defaults to in-browser Whisper with no keys", () => {
    expect(resolveSpeechConfig({})).toEqual({
      defaultProvider: "whisper",
      deepgramAvailable: false,
      whisperModel: DEFAULT_WHISPER_MODEL,
    });
  });

  it("offers Deepgram when a key is set but keeps Whisper as the default", () => {
    expect(resolveSpeechConfig({ DEEPGRAM_API_KEY: "key" })).toMatchObject({
      defaultProvider: "whisper",
      deepgramAvailable: true,
    });
  });

  it("makes Deepgram the default only when asked for and keyed", () => {
    expect(resolveSpeechConfig({ SPEECH_PROVIDER: "Deepgram", DEEPGRAM_API_KEY: "key" }).defaultProvider).toBe("deepgram");
    expect(resolveSpeechConfig({ SPEECH_PROVIDER: "deepgram" }).defaultProvider).toBe("whisper");
    expect(resolveSpeechConfig({ SPEECH_PROVIDER: "nonsense", DEEPGRAM_API_KEY: "key" }).defaultProvider).toBe("whisper");
  });

  it("takes the Whisper model from WHISPER_MODEL", () => {
    expect(resolveSpeechConfig({ WHISPER_MODEL: " onnx-community/whisper-tiny.en " }).whisperModel).toBe("onnx-community/whisper-tiny.en");
  });
});
