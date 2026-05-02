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
    YOUTUBE_API_KEY: "",
    YOUTUBE_LIVE_CHAT_ID: "",
    MAX_EVENT_CONTENT_LENGTH: 2000,
    MAX_RETAINED_EVENTS: 1000,
  },
}))

import { generateDialogue, parseDialogue } from "./dialogue.js"
import type { LLMMessage, LLMOptions, LLMProvider } from "./llm/index.js"
import type { ShowSummary, Topic } from "./types.js"

function topic(overrides: Partial<Topic> = {}): Topic {
  return {
    topic_id: "t1",
    title: "AI hosting AI",
    description: "Two hosts riff on AI radio shows.",
    event_ids: ["e1"],
    priority_score: 0.5,
    created_at: 0,
    status: "queued",
    ...overrides,
  }
}

function emptySummary(): ShowSummary {
  return { topics_covered: [], show_tone: "", running_jokes: [] }
}

type Recorded = { messages: LLMMessage[]; opts: LLMOptions }
type Scripted = string | Error

function makeProvider(scriptedResponses: Scripted[]): LLMProvider & {
  calls: Recorded[]
} {
  let i = 0
  const calls: Recorded[] = []
  const provider: LLMProvider & { calls: Recorded[] } = {
    name: "mock",
    calls,
    async complete(messages: LLMMessage[], opts: LLMOptions) {
      if (i >= scriptedResponses.length) {
        throw new Error(
          `makeProvider: exhausted scripted responses (call #${i + 1})`,
        )
      }
      calls.push({ messages, opts })
      const r = scriptedResponses[i]!
      i++
      if (r instanceof Error) throw r
      return r
    },
  }
  return provider
}

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe("parseDialogue", () => {
  it("parses simple alternating dialogue", () => {
    const raw = [
      "HOST_A: Hi everyone.",
      "HOST_B: Hello there.",
      "HOST_A: Today we have a topic.",
      "HOST_B: I'm curious to hear it.",
    ].join("\n")
    const turns = parseDialogue(raw)
    expect(turns).toEqual([
      { speaker: "HOST_A", text: "Hi everyone." },
      { speaker: "HOST_B", text: "Hello there." },
      { speaker: "HOST_A", text: "Today we have a topic." },
      { speaker: "HOST_B", text: "I'm curious to hear it." },
    ])
  })

  it("trims whitespace and skips blank lines", () => {
    const raw = [
      "   ",
      "  HOST_A:    Hello there.   ",
      "",
      "\tHOST_B:\tRight back at ya.",
      "",
    ].join("\n")
    const turns = parseDialogue(raw)
    expect(turns).toEqual([
      { speaker: "HOST_A", text: "Hello there." },
      { speaker: "HOST_B", text: "Right back at ya." },
    ])
  })

  it("skips lines that don't match the label pattern", () => {
    const raw = [
      "[Intro music]",
      "## Segment 1",
      "HOST_A: We are live.",
      "Narrator: ignored.",
      "HOST_B: Indeed we are.",
      "(applause)",
    ].join("\n")
    const turns = parseDialogue(raw)
    expect(turns).toEqual([
      { speaker: "HOST_A", text: "We are live." },
      { speaker: "HOST_B", text: "Indeed we are." },
    ])
  })

  it("coalesces consecutive same-speaker lines into one turn", () => {
    const raw = [
      "HOST_A: First sentence.",
      "HOST_A: Second sentence.",
      "HOST_B: My turn.",
      "HOST_B: Still my turn.",
      "HOST_B: One more.",
      "HOST_A: Back to me.",
    ].join("\n")
    const turns = parseDialogue(raw)
    expect(turns).toEqual([
      { speaker: "HOST_A", text: "First sentence. Second sentence." },
      { speaker: "HOST_B", text: "My turn. Still my turn. One more." },
      { speaker: "HOST_A", text: "Back to me." },
    ])
  })

  it("normalizes mixed-case labels to HOST_A / HOST_B", () => {
    const raw = [
      "Host_a: Lowercase a.",
      "host_b: lowercase b.",
      "HoSt_A: still A.",
    ].join("\n")
    const turns = parseDialogue(raw)
    expect(turns).toEqual([
      { speaker: "HOST_A", text: "Lowercase a." },
      { speaker: "HOST_B", text: "lowercase b." },
      { speaker: "HOST_A", text: "still A." },
    ])
  })

  it("returns [] for empty input", () => {
    expect(parseDialogue("")).toEqual([])
  })

  it("returns [] when no labeled lines are present", () => {
    const raw = [
      "Welcome to the show.",
      "[music plays]",
      "Narrator: nothing to see here.",
    ].join("\n")
    expect(parseDialogue(raw)).toEqual([])
  })
})

describe("generateDialogue", () => {
  const validDialogue = [
    "HOST_A: Welcome back, listeners.",
    "HOST_B: Glad to be here.",
    "HOST_A: Today's topic is AI hosting AI.",
    "HOST_B: A meta moment if I've ever heard one.",
    "HOST_A: Why do you think people care?",
    "HOST_B: Because the trivia practically writes itself.",
  ].join("\n")

  it("returns parsed turns when the provider produces valid alternating dialogue", async () => {
    const provider = makeProvider([validDialogue])
    const turns = await generateDialogue(topic(), emptySummary(), provider)
    expect(provider.calls).toHaveLength(1)
    expect(turns).toHaveLength(6)
    expect(turns[0]).toEqual({
      speaker: "HOST_A",
      text: "Welcome back, listeners.",
    })
    expect(turns.some((t) => t.speaker === "HOST_A")).toBe(true)
    expect(turns.some((t) => t.speaker === "HOST_B")).toBe(true)
  })

  it("includes the [[DIALOGUE_REQUEST]] marker in the user prompt", async () => {
    const provider = makeProvider([validDialogue])
    await generateDialogue(topic(), emptySummary(), provider)
    const userMsg = provider.calls[0]!.messages.find((m) => m.role === "user")
    expect(userMsg?.content).toContain("[[DIALOGUE_REQUEST]]")
    expect(userMsg?.content).toContain("AI hosting AI")
  })

  it("retries when the first response only includes HOST_A; second response with both wins", async () => {
    const onlyA = [
      "HOST_A: Solo monologue line one.",
      "HOST_A: Solo monologue line two.",
      "HOST_A: Solo monologue line three.",
      "HOST_A: Solo monologue line four.",
    ].join("\n")
    const provider = makeProvider([onlyA, validDialogue])
    const turns = await generateDialogue(topic(), emptySummary(), provider)
    expect(provider.calls).toHaveLength(2)
    // The retry call must include the assistant turn (prior bad output) and a
    // follow-up user message.
    const retryMessages = provider.calls[1]!.messages
    const roles = retryMessages.map((m) => m.role)
    expect(roles).toContain("assistant")
    expect(roles[roles.length - 1]).toBe("user")
    const lastUser = retryMessages[retryMessages.length - 1]!
    expect(lastUser.content).toMatch(/at least 4 total turns/i)
    // Validated parse from retry.
    expect(turns.some((t) => t.speaker === "HOST_A")).toBe(true)
    expect(turns.some((t) => t.speaker === "HOST_B")).toBe(true)
    expect(turns.length).toBeGreaterThanOrEqual(4)
  })

  it("falls back to the deterministic 2-turn script when both attempts return garbage", async () => {
    const provider = makeProvider([
      "no labels here, just narration.",
      "still nothing labeled.",
    ])
    const t = topic({ title: "Cats vs dogs" })
    const turns = await generateDialogue(t, emptySummary(), provider)
    expect(provider.calls).toHaveLength(2)
    expect(turns).toHaveLength(2)
    expect(turns[0]!.speaker).toBe("HOST_A")
    expect(turns[0]!.text).toContain("Cats vs dogs")
    expect(turns[1]!.speaker).toBe("HOST_B")
  })

  it("retries when the first call throws and uses the second call's parsed turns", async () => {
    const provider = makeProvider([
      new Error("network blip"),
      validDialogue,
    ])
    const turns = await generateDialogue(topic(), emptySummary(), provider)
    // Both calls were made (first threw, second returned valid dialogue).
    expect(provider.calls).toHaveLength(2)
    // Parsed turns came from the valid response, not the fallback.
    expect(turns.length).toBeGreaterThanOrEqual(4)
    expect(turns.some((t) => t.speaker === "HOST_A")).toBe(true)
    expect(turns.some((t) => t.speaker === "HOST_B")).toBe(true)
    // And the fallback-specific text should NOT be present.
    expect(turns[0]!.text).not.toMatch(/Welcome back\. Today we're going/)
  })

  it("falls back when both calls throw", async () => {
    const provider = makeProvider([
      new Error("first failure"),
      new Error("second failure"),
    ])
    const t = topic({ title: "Asteroid mining" })
    const turns = await generateDialogue(t, emptySummary(), provider)
    expect(turns).toHaveLength(2)
    expect(turns[0]!.text).toContain("Asteroid mining")
    expect(turns[0]!.speaker).toBe("HOST_A")
    expect(turns[1]!.speaker).toBe("HOST_B")
  })

  it("uses getLLMProvider() (mock with [[DIALOGUE_REQUEST]] marker) when called without a provider", async () => {
    // The mock provider in src/llm/index.ts returns valid alternating dialogue
    // when it sees [[DIALOGUE_REQUEST]] in the user prompt — we verify the
    // default-path call works end-to-end without injecting a provider.
    const turns = await generateDialogue(topic(), emptySummary())
    expect(turns.length).toBeGreaterThanOrEqual(4)
    expect(turns.some((t) => t.speaker === "HOST_A")).toBe(true)
    expect(turns.some((t) => t.speaker === "HOST_B")).toBe(true)
  })

  it("includes recent topics_covered context in the user prompt", async () => {
    const provider = makeProvider([validDialogue])
    const summary: ShowSummary = {
      topics_covered: [
        { topic_id: "old1", brief: "Earlier we covered space junk." },
        { topic_id: "old2", brief: "Then we talked about coffee rituals." },
      ],
      show_tone: "warm",
      running_jokes: ["the leftover bagel"],
    }
    await generateDialogue(topic(), summary, provider)
    const userMsg = provider.calls[0]!.messages.find((m) => m.role === "user")
    expect(userMsg?.content).toContain("space junk")
    expect(userMsg?.content).toContain("coffee rituals")
    expect(userMsg?.content).toContain("the leftover bagel")
  })
})
