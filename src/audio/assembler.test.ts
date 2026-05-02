import { promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Turn } from "../types.js"
import { silence, writeWav } from "./wav.js"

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
    MUX_TOKEN_ID: "",
    MUX_TOKEN_SECRET: "",
    MUX_PLAYBACK_POLICY: "public",
    MUX_POLL_INTERVAL_MS: 50,
    MUX_POLL_TIMEOUT_MS: 5_000,
    ...overrides,
  }
}

const sampleTurns: Turn[] = [
  { speaker: "HOST_A", text: "Hello world." },
  { speaker: "HOST_B", text: "Yes indeed." },
]

async function makeTempDir(): Promise<string> {
  const dir = join(tmpdir(), `ai-radio-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  await fs.mkdir(dir, { recursive: true })
  return dir
}

describe("assembleSegment", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("writes a WAV file to outDir and returns a ready AudioSegment", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()

    const oneSecondWav = writeWav(silence(1000, 22050), 22050)
    const synth = {
      name: "mock" as const,
      async synthesizeConversation() {
        return {
          audio: oneSecondWav,
          mediaType: "audio/wav",
          perTurnFailed: [],
        }
      },
    }

    const seg = await assembleSegment(sampleTurns, {
      topicId: "t1",
      outDir,
      synthesizer: synth,
    })

    expect(seg.topic_id).toBe("t1")
    expect(seg.status).toBe("ready")
    expect(seg.audio_url).toBe(`/audio/${seg.id}`)
    expect(seg.duration_ms).toBeGreaterThan(0)
    // 1 sec WAV ≈ 1000ms
    expect(seg.duration_ms).toBeGreaterThanOrEqual(900)
    expect(seg.duration_ms).toBeLessThanOrEqual(1100)

    // File must exist on disk with the expected name pattern.
    const expectedFile = join(outDir, `t1-${seg.id}.wav`)
    const stat = await fs.stat(expectedFile)
    expect(stat.isFile()).toBe(true)
    expect(stat.size).toBe(oneSecondWav.length)
  })

  it("throws when turns is empty", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    await expect(
      assembleSegment([], { topicId: "x", outDir }),
    ).rejects.toThrow(/no turns/)
  })

  it("passes turns to the synthesizer in order", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()

    let recorded: Turn[] | null = null
    const synth = {
      name: "mock" as const,
      async synthesizeConversation(turns: Turn[]) {
        recorded = turns.slice()
        // Random delay so test can verify order is preserved by the SDK contract.
        await new Promise((r) => setTimeout(r, 5))
        return {
          audio: writeWav(silence(100, 22050), 22050),
          mediaType: "audio/wav",
          perTurnFailed: [],
        }
      },
    }

    const turns: Turn[] = [
      { speaker: "HOST_A", text: "first" },
      { speaker: "HOST_B", text: "second" },
      { speaker: "HOST_A", text: "third" },
    ]
    await assembleSegment(turns, { topicId: "t2", outDir, synthesizer: synth })
    expect(recorded).not.toBeNull()
    expect(recorded!.map((t) => t.text)).toEqual(["first", "second", "third"])
    expect(recorded!.map((t) => t.speaker)).toEqual(["HOST_A", "HOST_B", "HOST_A"])
  })

  it("excludes failed turns when the synthesizer reports them (mock path)", async () => {
    const { __makeMockSynthesizerWithFailures } = await import("../tts/index.js")
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()

    const turns: Turn[] = [
      { speaker: "HOST_A", text: "alpha bravo charlie" },
      { speaker: "HOST_B", text: "delta echo foxtrot" }, // index 1 fails
      { speaker: "HOST_A", text: "golf hotel india" },
    ]
    const synth = __makeMockSynthesizerWithFailures([1])
    const synthAll = __makeMockSynthesizerWithFailures([])

    const segWithFailure = await assembleSegment(turns, {
      topicId: "t3",
      outDir,
      synthesizer: synth,
    })
    const segAll = await assembleSegment(turns, {
      topicId: "t3-all",
      outDir,
      synthesizer: synthAll,
    })

    const fileWithFailure = join(outDir, `t3-${segWithFailure.id}.wav`)
    const fileAll = join(outDir, `t3-all-${segAll.id}.wav`)

    const sizeWithFailure = (await fs.stat(fileWithFailure)).size
    const sizeAll = (await fs.stat(fileAll)).size
    // Excluding one turn must produce a strictly smaller file.
    expect(sizeWithFailure).toBeLessThan(sizeAll)
  })

  it("propagates synthesizer errors", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    const failing = {
      name: "mock" as const,
      async synthesizeConversation() {
        throw new Error("synth boom")
      },
    }
    await expect(
      assembleSegment(
        [{ speaker: "HOST_A" as const, text: "hi" }],
        { topicId: "t1", outDir, synthesizer: failing },
      ),
    ).rejects.toThrow(/synth boom/)
    // No file should have been written when the synthesizer throws — the
    // assembler must fail before any disk write.
    const left = await fs.readdir(outDir).catch(() => [] as string[])
    expect(left).toEqual([])
  })

  it("returns local URL when Mux client is disabled (default)", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    const oneSecondWav = writeWav(silence(1000, 22050), 22050)
    const synth = {
      name: "mock" as const,
      async synthesizeConversation() {
        return { audio: oneSecondWav, mediaType: "audio/wav", perTurnFailed: [] }
      },
    }
    const seg = await assembleSegment(sampleTurns, {
      topicId: "tdis",
      outDir,
      synthesizer: synth,
      muxClient: { enabled: false, async uploadAudio() { throw new Error("nope") } },
    })
    expect(seg.audio_url).toBe(`/audio/${seg.id}`)
    expect(seg.status).toBe("ready")
  })

  it("returns Mux m3u8 URL when Mux client succeeds", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    const oneSecondWav = writeWav(silence(1000, 22050), 22050)
    const synth = {
      name: "mock" as const,
      async synthesizeConversation() {
        return { audio: oneSecondWav, mediaType: "audio/wav", perTurnFailed: [] }
      },
    }
    const seg = await assembleSegment(sampleTurns, {
      topicId: "tmux",
      outDir,
      synthesizer: synth,
      muxClient: {
        enabled: true,
        async uploadAudio() {
          return {
            assetId: "asset-abc",
            playbackId: "playback-xyz",
            playbackUrl: "https://stream.mux.com/playback-xyz.m3u8",
          }
        },
      },
    })
    expect(seg.audio_url).toBe("https://stream.mux.com/playback-xyz.m3u8")
    expect(seg.status).toBe("ready")
  })

  it("falls back to local URL when Mux upload throws", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    const oneSecondWav = writeWav(silence(1000, 22050), 22050)
    const synth = {
      name: "mock" as const,
      async synthesizeConversation() {
        return { audio: oneSecondWav, mediaType: "audio/wav", perTurnFailed: [] }
      },
    }
    // Silence the warn in this test path.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    const seg = await assembleSegment(sampleTurns, {
      topicId: "tfb",
      outDir,
      synthesizer: synth,
      muxClient: {
        enabled: true,
        async uploadAudio() {
          throw new Error("mux down")
        },
      },
    })
    expect(seg.audio_url).toBe(`/audio/${seg.id}`)
    expect(seg.status).toBe("ready")
    warnSpy.mockRestore()
  })

  it("uses .mp3 extension when mediaType is audio/mpeg", async () => {
    const { assembleSegment } = await import("./assembler.js")
    const outDir = await makeTempDir()
    const synth = {
      name: "mock" as const,
      async synthesizeConversation() {
        // Not actually a real mp3 — we just check the extension is honored.
        return {
          audio: new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]),
          mediaType: "audio/mpeg",
          perTurnFailed: [],
        }
      },
    }
    const seg = await assembleSegment(sampleTurns, {
      topicId: "tmp3",
      outDir,
      synthesizer: synth,
    })
    const expected = join(outDir, `tmp3-${seg.id}.mp3`)
    const stat = await fs.stat(expected)
    expect(stat.isFile()).toBe(true)
    // MP3 path uses heuristic; should be at least 20s default floor.
    expect(seg.duration_ms).toBeGreaterThanOrEqual(20_000)
  })
})
