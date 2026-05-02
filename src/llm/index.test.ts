import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// We re-import the module under test in each describe block so the config
// mock (with different LLM_PROVIDER / API key combos) is applied fresh.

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
    YOUTUBE_API_KEY: "",
    YOUTUBE_LIVE_CHAT_ID: "",
    MAX_EVENT_CONTENT_LENGTH: 2000,
    MAX_RETAINED_EVENTS: 1000,
    ...overrides,
  }
}

describe("getLLMProvider — selector", () => {
  beforeEach(() => {
    vi.resetModules()
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("returns mock when LLM_PROVIDER=mock", async () => {
    vi.doMock("../config.js", () => ({ config: makeConfig({ LLM_PROVIDER: "mock" }) }))
    const { getLLMProvider } = await import("./index.js")
    expect(getLLMProvider().name).toBe("mock")
  })

  it("returns openai when LLM_PROVIDER=openai and key is set", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({ LLM_PROVIDER: "openai", OPENAI_API_KEY: "sk-test" }),
    }))
    const { getLLMProvider } = await import("./index.js")
    expect(getLLMProvider().name).toBe("openai")
  })

  it("falls back to mock when LLM_PROVIDER=openai but key is empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.doMock("../config.js", () => ({
      config: makeConfig({ LLM_PROVIDER: "openai", OPENAI_API_KEY: "" }),
    }))
    const { getLLMProvider, __resetLLMWarnFlagForTests } = await import("./index.js")
    __resetLLMWarnFlagForTests()
    const p = getLLMProvider()
    expect(p.name).toBe("mock")
    expect(warn).toHaveBeenCalled()
  })

  it("returns anthropic when LLM_PROVIDER=anthropic and key is set", async () => {
    vi.doMock("../config.js", () => ({
      config: makeConfig({
        LLM_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "sk-ant-test",
      }),
    }))
    const { getLLMProvider } = await import("./index.js")
    expect(getLLMProvider().name).toBe("anthropic")
  })

  it("falls back to mock when LLM_PROVIDER=anthropic but key is empty", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    vi.doMock("../config.js", () => ({
      config: makeConfig({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "" }),
    }))
    const { getLLMProvider, __resetLLMWarnFlagForTests } = await import("./index.js")
    __resetLLMWarnFlagForTests()
    const p = getLLMProvider()
    expect(p.name).toBe("mock")
    expect(warn).toHaveBeenCalled()
  })
})

describe("mock provider — marker behavior", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock("../config.js", () => ({ config: makeConfig({ LLM_PROVIDER: "mock" }) }))
  })
  afterEach(() => {
    vi.resetModules()
  })

  it("[[CLASSIFY_REQUEST]] returns valid JSON containing the event ids from the prompt", async () => {
    const { __mockProviderForTests } = await import("./index.js")
    const userPrompt = [
      "[[CLASSIFY_REQUEST]]",
      "Events:",
      JSON.stringify([
        { id: "evt-aaa", content: "x" },
        { id: "evt-bbb", content: "y" },
      ]),
    ].join("\n")
    const out = await __mockProviderForTests.complete(
      [
        { role: "system", content: "..." },
        { role: "user", content: userPrompt },
      ],
      { model: "mock" },
    )
    const parsed = JSON.parse(out)
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed[0].topic_id).toBe("mock_topic_1")
    expect(parsed[0].event_ids).toEqual(
      expect.arrayContaining(["evt-aaa", "evt-bbb"]),
    )
    expect(typeof parsed[0].priority_score).toBe("number")
  })

  it("[[DIALOGUE_REQUEST]] returns transcript with HOST_A and HOST_B", async () => {
    const { __mockProviderForTests } = await import("./index.js")
    const out = await __mockProviderForTests.complete(
      [
        { role: "user", content: "[[DIALOGUE_REQUEST]] title: \"Mock Topic\"" },
      ],
      { model: "mock" },
    )
    expect(out).toContain("HOST_A:")
    expect(out).toContain("HOST_B:")
  })

  it("[[SUMMARY_REQUEST]] returns a one-sentence string", async () => {
    const { __mockProviderForTests } = await import("./index.js")
    const out = await __mockProviderForTests.complete(
      [{ role: "user", content: '[[SUMMARY_REQUEST]] "title": "Mock Topic"' }],
      { model: "mock" },
    )
    expect(typeof out).toBe("string")
    expect(out.length).toBeGreaterThan(0)
    // One sentence ≈ a single period at the end with no internal newline.
    expect(out.includes("\n")).toBe(false)
    expect(out).toMatch(/Mock Topic/)
  })

  it("returns a generic mock response when no marker is present", async () => {
    const { __mockProviderForTests } = await import("./index.js")
    const out = await __mockProviderForTests.complete(
      [{ role: "user", content: "hello" }],
      { model: "mock" },
    )
    expect(out).toBe("mock response")
  })
})

describe("openai provider — fetch wiring", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("posts to the chat completions endpoint with bearer auth and json body", async () => {
    const { __makeOpenAIProviderForTests } = await import("./index.js")
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "hello world" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )

    const provider = __makeOpenAIProviderForTests("sk-test-123")
    const out = await provider.complete(
      [
        { role: "system", content: "S" },
        { role: "user", content: "U" },
      ],
      { model: "gpt-4o-mini", responseFormat: "json", temperature: 0.5 },
    )

    expect(out).toBe("hello world")
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("https://api.openai.com/v1/chat/completions")
    expect(init.method).toBe("POST")
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe("Bearer sk-test-123")
    expect(headers["Content-Type"]).toBe("application/json")
    const body = JSON.parse(init.body as string)
    expect(body.model).toBe("gpt-4o-mini")
    expect(body.messages).toEqual([
      { role: "system", content: "S" },
      { role: "user", content: "U" },
    ])
    expect(body.response_format).toEqual({ type: "json_object" })
    expect(body.temperature).toBe(0.5)
  })

  it("throws on non-2xx including the response body", async () => {
    const { __makeOpenAIProviderForTests } = await import("./index.js")
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("rate limited", { status: 429 }),
    )
    const provider = __makeOpenAIProviderForTests("sk-x")
    await expect(
      provider.complete([{ role: "user", content: "u" }], { model: "m" }),
    ).rejects.toThrow(/429.*rate limited/)
  })
})

describe("anthropic provider — fetch wiring", () => {
  beforeEach(() => {
    vi.resetModules()
    vi.doMock("../config.js", () => ({ config: makeConfig() }))
  })
  afterEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
  })

  it("posts to messages endpoint with x-api-key + anthropic-version, splits system out", async () => {
    const { __makeAnthropicProviderForTests } = await import("./index.js")
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          content: [
            { type: "text", text: "part one " },
            { type: "text", text: "part two" },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    )

    const provider = __makeAnthropicProviderForTests("sk-ant-test")
    const out = await provider.complete(
      [
        { role: "system", content: "system instructions" },
        { role: "user", content: "hi" },
      ],
      { model: "claude-3-5-sonnet-latest", maxTokens: 256, temperature: 0.3 },
    )

    expect(out).toBe("part one part two")
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("https://api.anthropic.com/v1/messages")
    expect(init.method).toBe("POST")
    const headers = init.headers as Record<string, string>
    expect(headers["x-api-key"]).toBe("sk-ant-test")
    expect(headers["anthropic-version"]).toBe("2023-06-01")
    const body = JSON.parse(init.body as string)
    expect(body.model).toBe("claude-3-5-sonnet-latest")
    expect(body.max_tokens).toBe(256)
    expect(body.temperature).toBe(0.3)
    expect(body.system).toBe("system instructions")
    // System message must be filtered out of `messages`.
    expect(body.messages).toEqual([{ role: "user", content: "hi" }])
  })

  it("throws on non-2xx including the response body", async () => {
    const { __makeAnthropicProviderForTests } = await import("./index.js")
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("bad request", { status: 400 }),
    )
    const provider = __makeAnthropicProviderForTests("sk-ant-x")
    await expect(
      provider.complete([{ role: "user", content: "u" }], { model: "m" }),
    ).rejects.toThrow(/400.*bad request/)
  })
})
