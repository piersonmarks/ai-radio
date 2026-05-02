import { promises as fs } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("./config.js", () => ({
  config: {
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
  },
}))

import Fastify from "fastify"
import { __resetStateForTests, appendSegment } from "./state.js"
import { registerStreamRoutes } from "./streamer.js"
import { silence, writeWav } from "./audio/wav.js"

async function makeTempDir(): Promise<string> {
  const dir = join(
    tmpdir(),
    `ai-radio-streamer-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  )
  await fs.mkdir(dir, { recursive: true })
  return dir
}

beforeEach(() => {
  __resetStateForTests()
})

afterEach(() => {
  __resetStateForTests()
})

describe("GET /audio/:segmentId", () => {
  it("returns the file when it exists in the audio dir", async () => {
    const audioDir = await makeTempDir()
    const segmentId = "00000000-0000-4000-8000-000000000abc"
    const wav = writeWav(silence(50, 22050), 22050)
    const filename = `topic-${segmentId}.wav`
    await fs.writeFile(join(audioDir, filename), wav)

    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({
        method: "GET",
        url: `/audio/${segmentId}`,
      })
      expect(res.statusCode).toBe(200)
      expect(res.headers["content-type"]).toMatch(/audio\/wav/)
      expect(res.rawPayload.length).toBe(wav.length)
    } finally {
      await app.close()
    }
  })

  it("returns 404 for an unknown segmentId", async () => {
    const audioDir = await makeTempDir()
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({
        method: "GET",
        url: "/audio/does-not-exist",
      })
      expect(res.statusCode).toBe(404)
    } finally {
      await app.close()
    }
  })

  it("returns mp3 mediaType for .mp3 files", async () => {
    const audioDir = await makeTempDir()
    const segmentId = "00000000-0000-4000-8000-0000000000a3"
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00])
    await fs.writeFile(join(audioDir, `t-${segmentId}.mp3`), fakeMp3)
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({
        method: "GET",
        url: `/audio/${segmentId}`,
      })
      expect(res.statusCode).toBe(200)
      expect(res.headers["content-type"]).toMatch(/audio\/mpeg/)
    } finally {
      await app.close()
    }
  })

  it("returns 404 for non-UUID segmentId values", async () => {
    const audioDir = await makeTempDir()
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      for (const bad of ["abc", "foo", "not-a-uuid", "12345"]) {
        const res = await app.inject({
          method: "GET",
          url: `/audio/${bad}`,
        })
        expect(res.statusCode).toBe(404)
        expect(res.json()).toEqual({ ok: false, error: "segment not found" })
      }
    } finally {
      await app.close()
    }
  })

  it("returns 404 for path-traversal-ish segmentId values", async () => {
    const audioDir = await makeTempDir()
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      // Encoded path-traversal attempts: Fastify decodes the param, but the
      // decoded string still won't match the UUID pattern.
      for (const bad of [
        "..%2Fetc%2Fpasswd",
        "..%2F..%2Fetc%2Fpasswd",
        "%2E%2E%2Fetc%2Fpasswd",
      ]) {
        const res = await app.inject({
          method: "GET",
          url: `/audio/${bad}`,
        })
        expect(res.statusCode).toBe(404)
        expect(res.json()).toEqual({ ok: false, error: "segment not found" })
      }
    } finally {
      await app.close()
    }
  })

  it("does not match files with the segmentId only as a substring (e.g. .bin garbage)", async () => {
    const audioDir = await makeTempDir()
    const segmentId = "00000000-0000-4000-8000-000000000abc"
    // A file whose name *contains* the segmentId but does not end with
    // -<id>.<ext> for a known extension. Old substring matching would have
    // accepted this; tightened endsWith logic must reject it.
    await fs.writeFile(
      join(audioDir, `garbage-${segmentId}.bin.txt`),
      new Uint8Array([0x00]),
    )
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({
        method: "GET",
        url: `/audio/${segmentId}`,
      })
      expect(res.statusCode).toBe(404)
    } finally {
      await app.close()
    }
  })
})

describe("GET /stream", () => {
  it("returns 204 when no segments exist", async () => {
    const audioDir = await makeTempDir()
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({ method: "GET", url: "/stream" })
      expect(res.statusCode).toBe(204)
    } finally {
      await app.close()
    }
  })

  it("returns 204 when no segment is ready", async () => {
    const audioDir = await makeTempDir()
    appendSegment({
      id: "abc",
      topic_id: "t",
      audio_url: "/audio/abc",
      duration_ms: 1000,
      created_at: 1,
      status: "failed",
    })
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({ method: "GET", url: "/stream" })
      expect(res.statusCode).toBe(204)
    } finally {
      await app.close()
    }
  })

  it("serves the latest ready segment file", async () => {
    const audioDir = await makeTempDir()
    const oldId = "00000000-0000-4000-8000-000000000001"
    const newId = "00000000-0000-4000-8000-000000000002"
    const oldWav = writeWav(silence(50, 22050), 22050)
    const newWav = writeWav(silence(100, 22050), 22050)
    await fs.writeFile(join(audioDir, `topic-${oldId}.wav`), oldWav)
    await fs.writeFile(join(audioDir, `topic-${newId}.wav`), newWav)

    appendSegment({
      id: oldId,
      topic_id: "t",
      audio_url: `/audio/${oldId}`,
      duration_ms: 50,
      created_at: 1,
      status: "ready",
    })
    appendSegment({
      id: newId,
      topic_id: "t",
      audio_url: `/audio/${newId}`,
      duration_ms: 100,
      created_at: 2,
      status: "ready",
    })

    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({ method: "GET", url: "/stream" })
      expect(res.statusCode).toBe(200)
      expect(res.headers["content-type"]).toMatch(/audio\/wav/)
      expect(res.rawPayload.length).toBe(newWav.length)
    } finally {
      await app.close()
    }
  })

  it("returns 204 when the latest ready segment has no file on disk", async () => {
    const audioDir = await makeTempDir()
    appendSegment({
      id: "missing",
      topic_id: "t",
      audio_url: "/audio/missing",
      duration_ms: 100,
      created_at: 1,
      status: "ready",
    })
    const app = Fastify()
    await registerStreamRoutes(app, { audioDir })
    await app.ready()
    try {
      const res = await app.inject({ method: "GET", url: "/stream" })
      expect(res.statusCode).toBe(204)
    } finally {
      await app.close()
    }
  })
})
