import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("../config.js", () => ({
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
    YOUTUBE_API_KEY: "",
    YOUTUBE_LIVE_CHAT_ID: "",
    // Small cap so the over-length test is fast.
    MAX_EVENT_CONTENT_LENGTH: 20,
    MAX_RETAINED_EVENTS: 1000,
  },
}))

import Fastify from "fastify"
import { __resetStateForTests, state } from "../state.js"
import { ingestManualEvent, registerEventRoutes } from "./manual.js"

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

beforeEach(() => {
  __resetStateForTests()
})

afterEach(() => {
  __resetStateForTests()
})

describe("ingestManualEvent", () => {
  it("rejects when content is missing (undefined)", () => {
    const result = ingestManualEvent({ content: undefined })
    expect(result).toEqual({ ok: false, error: "content must be a string" })
  })

  it("rejects when content is a non-string (number)", () => {
    const result = ingestManualEvent({ content: 42 as unknown })
    expect(result).toEqual({ ok: false, error: "content must be a string" })
  })

  it("rejects empty string content via the empty-content check", () => {
    const result = ingestManualEvent({ content: "" })
    expect(result).toEqual({ ok: false, error: "content cannot be empty" })
  })

  it("rejects whitespace-only content", () => {
    const result = ingestManualEvent({ content: "   \t\n" })
    expect(result).toEqual({ ok: false, error: "content cannot be empty" })
  })

  it("rejects content over MAX_EVENT_CONTENT_LENGTH", () => {
    // mocked cap is 20
    const tooLong = "a".repeat(21)
    const result = ingestManualEvent({ content: tooLong })
    expect(result).toEqual({ ok: false, error: "content exceeds max length" })
  })

  it("accepts content exactly at MAX_EVENT_CONTENT_LENGTH", () => {
    const exact = "a".repeat(20)
    const result = ingestManualEvent({ content: exact })
    expect(result.ok).toBe(true)
  })

  it("rejects non-string author", () => {
    const result = ingestManualEvent({
      content: "hello",
      author: 123 as unknown,
    })
    expect(result).toEqual({ ok: false, error: "author must be a string" })
  })

  it("on success, creates an Event and pushes to state.unprocessedEvents", () => {
    const result = ingestManualEvent({
      content: "hello world",
      author: "judge",
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    const e = result.event
    expect(e.id).toMatch(UUID_RE)
    expect(e.source).toBe("manual")
    expect(e.content).toBe("hello world")
    expect(e.author).toBe("judge")
    expect(typeof e.timestamp).toBe("number")
    expect(state.unprocessedEvents).toHaveLength(1)
    expect(state.unprocessedEvents[0]).toBe(e)
  })

  it("stores content as-is (no trimming) when content has trailing whitespace", () => {
    const raw = "hello world   "
    const result = ingestManualEvent({ content: raw })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    expect(result.event.content).toBe(raw)
  })

  it("omits author when not provided", () => {
    const result = ingestManualEvent({ content: "hello" })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    expect(result.event.author).toBeUndefined()
  })

  it("uses the injected now() for timestamp", () => {
    const result = ingestManualEvent({ content: "hello" }, () => 42)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error("unreachable")
    expect(result.event.timestamp).toBe(42)
  })

  it("creates distinct ids across calls", () => {
    const a = ingestManualEvent({ content: "one" })
    const b = ingestManualEvent({ content: "two" })
    if (!a.ok || !b.ok) throw new Error("unreachable")
    expect(a.event.id).not.toBe(b.event.id)
  })
})

describe("POST /events (registerEventRoutes)", () => {
  async function buildApp() {
    const app = Fastify()
    await registerEventRoutes(app)
    await app.ready()
    return app
  }

  it("returns 200 + ok+event_id on a valid payload", async () => {
    const app = await buildApp()
    try {
      const res = await app.inject({
        method: "POST",
        url: "/events",
        payload: { content: "hello" },
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { ok: boolean; event_id: string }
      expect(body.ok).toBe(true)
      expect(typeof body.event_id).toBe("string")
      expect(body.event_id).toMatch(UUID_RE)
      expect(state.unprocessedEvents).toHaveLength(1)
      expect(state.unprocessedEvents[0]!.id).toBe(body.event_id)
    } finally {
      await app.close()
    }
  })

  it("returns 400 on empty body", async () => {
    const app = await buildApp()
    try {
      const res = await app.inject({
        method: "POST",
        url: "/events",
        payload: {},
      })
      expect(res.statusCode).toBe(400)
      const body = res.json() as { ok: boolean; error: string }
      expect(body.ok).toBe(false)
      expect(body.error).toBe("content must be a string")
      expect(state.unprocessedEvents).toHaveLength(0)
    } finally {
      await app.close()
    }
  })

  it("returns 400 on empty content string", async () => {
    const app = await buildApp()
    try {
      const res = await app.inject({
        method: "POST",
        url: "/events",
        payload: { content: "" },
      })
      expect(res.statusCode).toBe(400)
      const body = res.json() as { ok: boolean; error: string }
      expect(body.ok).toBe(false)
      // empty string is still typeof "string" — but the empty/whitespace check also rejects it.
      expect(body.error).toBe("content cannot be empty")
      expect(state.unprocessedEvents).toHaveLength(0)
    } finally {
      await app.close()
    }
  })

  it("returns 400 on whitespace-only content", async () => {
    const app = await buildApp()
    try {
      const res = await app.inject({
        method: "POST",
        url: "/events",
        payload: { content: "   " },
      })
      expect(res.statusCode).toBe(400)
      const body = res.json() as { ok: boolean; error: string }
      expect(body.error).toBe("content cannot be empty")
    } finally {
      await app.close()
    }
  })
})
