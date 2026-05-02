import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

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
    MUX_POLL_INTERVAL_MS: 5,
    MUX_POLL_TIMEOUT_MS: 1_000,
    ...overrides,
  }
}

describe("getMuxClient", () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("returns enabled:false when MUX_TOKEN_ID is empty", async () => {
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient()
    expect(client.enabled).toBe(false)
    await expect(
      client.uploadAudio({ bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/wav" }),
    ).rejects.toThrow(/disabled/i)
  })

  it("returns enabled:false when MUX_TOKEN_SECRET is empty", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ MUX_TOKEN_ID: "id", MUX_TOKEN_SECRET: "" }),
    }))
    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient()
    expect(client.enabled).toBe(false)
  })

  it("uploads bytes and returns playback URL on success", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ MUX_TOKEN_ID: "id", MUX_TOKEN_SECRET: "secret" }),
    }))

    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => {
      return new Response("ok", { status: 200 })
    })
    vi.stubGlobal("fetch", fetchMock)

    const createCalls: unknown[] = []
    const sdk = {
      video: {
        uploads: {
          async create(body: unknown) {
            createCalls.push(body)
            return { id: "u1", url: "https://upload.example/u1" }
          },
          async retrieve(id: string) {
            return { id, asset_id: "a1", status: "asset_created" }
          },
        },
        assets: {
          async retrieve(id: string) {
            return {
              id,
              status: "ready",
              playback_ids: [{ id: "pb-123", policy: "public" }],
            }
          },
        },
      },
    }

    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    expect(client.enabled).toBe(true)
    const result = await client.uploadAudio({
      bytes: new Uint8Array([0xa, 0xb, 0xc]),
      mediaType: "audio/wav",
    })
    expect(result).toEqual({
      assetId: "a1",
      playbackId: "pb-123",
      playbackUrl: "https://stream.mux.com/pb-123.m3u8",
    })

    // Verify uploads.create was called with expected new_asset_settings shape.
    expect(createCalls).toHaveLength(1)
    const created = createCalls[0] as {
      cors_origin: string
      new_asset_settings: { playback_policy: string[]; mp4_support: string }
    }
    expect(created.cors_origin).toBe("*")
    expect(created.new_asset_settings.playback_policy).toEqual(["public"])
    expect(created.new_asset_settings.mp4_support).toBe("none")

    // Verify the PUT request happened with the right Content-Type.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [putUrl, putInit] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(putUrl).toBe("https://upload.example/u1")
    expect(putInit.method).toBe("PUT")
    const headers = putInit.headers as Record<string, string>
    expect(headers["Content-Type"]).toBe("audio/wav")
  })

  it("polls until asset becomes ready", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({
        MUX_TOKEN_ID: "id",
        MUX_TOKEN_SECRET: "secret",
        MUX_POLL_INTERVAL_MS: 5,
        MUX_POLL_TIMEOUT_MS: 1_000,
      }),
    }))
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })))

    let assetCalls = 0
    const sdk = {
      video: {
        uploads: {
          async create() {
            return { id: "u", url: "https://upload.example/u" }
          },
          async retrieve(id: string) {
            return { id, asset_id: "a" }
          },
        },
        assets: {
          async retrieve(id: string) {
            assetCalls += 1
            if (assetCalls < 3) {
              return { id, status: "preparing" }
            }
            return {
              id,
              status: "ready",
              playback_ids: [{ id: "pb-final", policy: "public" }],
            }
          },
        },
      },
    }

    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    const result = await client.uploadAudio({
      bytes: new Uint8Array([1]),
      mediaType: "audio/wav",
    })
    expect(result.playbackUrl).toBe("https://stream.mux.com/pb-final.m3u8")
    expect(assetCalls).toBeGreaterThanOrEqual(3)
  })

  it("rejects with timeout error when asset never becomes ready", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({
        MUX_TOKEN_ID: "id",
        MUX_TOKEN_SECRET: "secret",
        MUX_POLL_INTERVAL_MS: 2,
        MUX_POLL_TIMEOUT_MS: 30,
      }),
    }))
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })))

    const sdk = {
      video: {
        uploads: {
          async create() {
            return { id: "u", url: "https://upload.example/u" }
          },
          async retrieve(id: string) {
            return { id, asset_id: "a" }
          },
        },
        assets: {
          async retrieve(id: string) {
            return { id, status: "preparing" }
          },
        },
      },
    }

    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    await expect(
      client.uploadAudio({ bytes: new Uint8Array([1]), mediaType: "audio/wav" }),
    ).rejects.toThrow(/did not become ready/i)
  })

  it("aborts polling when abortSignal is triggered", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({
        MUX_TOKEN_ID: "id",
        MUX_TOKEN_SECRET: "secret",
        MUX_POLL_INTERVAL_MS: 20,
        MUX_POLL_TIMEOUT_MS: 5_000,
      }),
    }))
    vi.stubGlobal("fetch", vi.fn(async () => new Response("ok", { status: 200 })))

    const sdk = {
      video: {
        uploads: {
          async create() {
            return { id: "u", url: "https://upload.example/u" }
          },
          async retrieve(id: string) {
            return { id, asset_id: "a" }
          },
        },
        assets: {
          async retrieve(id: string) {
            return { id, status: "preparing" }
          },
        },
      },
    }

    const ctrl = new AbortController()
    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    setTimeout(() => ctrl.abort(), 30)
    await expect(
      client.uploadAudio({
        bytes: new Uint8Array([1]),
        mediaType: "audio/wav",
        abortSignal: ctrl.signal,
      }),
    ).rejects.toThrow(/abort/i)
  })

  it("rejects with timeout error when PUT stalls indefinitely", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({
        MUX_TOKEN_ID: "id",
        MUX_TOKEN_SECRET: "secret",
        MUX_POLL_INTERVAL_MS: 2,
        MUX_POLL_TIMEOUT_MS: 50,
      }),
    }))

    // Simulate a hung upload endpoint: fetch resolves only when its signal
    // aborts (mirroring real fetch semantics so the timeout path is exercised).
    const fetchMock = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal
          if (!signal) return
          if (signal.aborted) {
            reject(
              signal.reason instanceof Error
                ? signal.reason
                : new Error("aborted"),
            )
            return
          }
          signal.addEventListener(
            "abort",
            () => {
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new Error("aborted"),
              )
            },
            { once: true },
          )
        }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const sdk = {
      video: {
        uploads: {
          async create() {
            return { id: "u", url: "https://upload.example/u" }
          },
          async retrieve(id: string) {
            return { id, asset_id: "a" }
          },
        },
        assets: {
          async retrieve(id: string) {
            return {
              id,
              status: "ready",
              playback_ids: [{ id: "pb", policy: "public" }],
            }
          },
        },
      },
    }

    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    await expect(
      client.uploadAudio({ bytes: new Uint8Array([1]), mediaType: "audio/wav" }),
    ).rejects.toThrow(/timed out/i)
  })

  it("throws when uploads.create returns no upload URL", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ MUX_TOKEN_ID: "id", MUX_TOKEN_SECRET: "secret" }),
    }))
    const sdk = {
      video: {
        uploads: {
          async create() {
            return { id: "u" } // no url
          },
          async retrieve() {
            return { id: "u" }
          },
        },
        assets: {
          async retrieve() {
            return { id: "a", status: "ready" }
          },
        },
      },
    }
    const { getMuxClient } = await import("./index.js")
    const client = getMuxClient({ sdk, forceEnabled: true })
    await expect(
      client.uploadAudio({ bytes: new Uint8Array([1]), mediaType: "audio/wav" }),
    ).rejects.toThrow(/no upload URL/i)
  })
})
