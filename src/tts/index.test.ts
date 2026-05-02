import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Turn } from "../types.js"

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    PORT: 3000,
    LLM_PROVIDER: "mock",
    CLASSIFIER_MODEL: "",
    DIALOGUE_MODEL: "",
    SUMMARY_MODEL: "",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    TTS_PROVIDER: "mock",
    WAVEFORM_API_KEY: "",
    WAVEFORM_BASE_URL: "",
    WAVEFORM_MAYA_VOICE_ID: "",
    WAVEFORM_THEO_VOICE_ID: "",
    ELEVENLABS_API_KEY: "",
    ELEVENLABS_MAYA_VOICE_ID: "",
    ELEVENLABS_THEO_VOICE_ID: "",
    SPEECH_GATEWAY_API_KEY: "",
    TTS_MODEL_HOST_A: "openai/gpt-4o-mini-tts",
    TTS_MODEL_HOST_B: "openai/gpt-4o-mini-tts",
    TTS_VOICE_HOST_A: "alloy",
    TTS_VOICE_HOST_B: "onyx",
    YOUTUBE_API_KEY: "",
    YOUTUBE_LIVE_CHAT_ID: "",
    MAX_EVENT_CONTENT_LENGTH: 2000,
    MAX_RETAINED_EVENTS: 1000,
    MAX_SEGMENTS_DISK: 100,
    ...overrides,
  }
}

const sampleTurns: Turn[] = [
  { speaker: "HOST_A", text: "Welcome to the show." },
  { speaker: "HOST_B", text: "Thanks for tuning in." },
  { speaker: "HOST_A", text: "Today's topic is cool." },
  { speaker: "HOST_B", text: "Indeed it is, indeed it is." },
]

describe("mock synthesizer", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("produces a non-empty Uint8Array with audio/wav mediaType", async () => {
    const { __mockSynthesizerForTests } = await import("./index.js")
    const result = await __mockSynthesizerForTests.synthesizeConversation(sampleTurns)
    expect(result.audio).toBeInstanceOf(Uint8Array)
    expect(result.audio.length).toBeGreaterThan(44) // header + payload
    expect(result.mediaType).toBe("audio/wav")
    expect(result.perTurnFailed).toEqual([])
  })

  it("returned WAV starts with RIFF/WAVE", async () => {
    const { __mockSynthesizerForTests } = await import("./index.js")
    const result = await __mockSynthesizerForTests.synthesizeConversation(sampleTurns)
    const head = String.fromCharCode(...Array.from(result.audio.subarray(0, 4)))
    const wave = String.fromCharCode(...Array.from(result.audio.subarray(8, 12)))
    expect(head).toBe("RIFF")
    expect(wave).toBe("WAVE")
  })

  it("fails-only mock excludes failed turns from output and records perTurnFailed", async () => {
    const { __makeMockSynthesizerWithFailures } = await import("./index.js")
    const synth = __makeMockSynthesizerWithFailures([1])
    const fullResult = await synth.synthesizeConversation(sampleTurns)
    const refResult = await synth.synthesizeConversation([])
    expect(fullResult.perTurnFailed).toEqual([1])
    // Audio length for 3 surviving turns must exceed 0 surviving turns.
    expect(fullResult.audio.length).toBeGreaterThan(refResult.audio.length)
  })
})

describe("getSynthesizer — selector", () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("returns the mock synthesizer when no keys are set", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
    const { getSynthesizer, __resetTtsWarnFlagForTests } = await import("./index.js")
    __resetTtsWarnFlagForTests()
    const s = getSynthesizer()
    expect(s.name).toBe("mock")
  })

  it("warns once when falling back to mock", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
    const { getSynthesizer, __resetTtsWarnFlagForTests } = await import("./index.js")
    __resetTtsWarnFlagForTests()
    getSynthesizer()
    getSynthesizer()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it("returns speech-sdk when SPEECH_GATEWAY_API_KEY is set", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ SPEECH_GATEWAY_API_KEY: "sg-test" }),
    }))
    const { getSynthesizer } = await import("./index.js")
    expect(getSynthesizer().name).toBe("speech-sdk")
  })

  it("returns speech-sdk when OPENAI_API_KEY is set and gateway is missing", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ OPENAI_API_KEY: "sk-test" }),
    }))
    const { getSynthesizer } = await import("./index.js")
    expect(getSynthesizer().name).toBe("speech-sdk")
  })
})
