import { describe, expect, it, vi } from "vitest"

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

import {
  deterministicBrief,
  trimToWordBoundary,
  updateSummary,
} from "./summary.js"
import type { ShowSummary, Topic, Turn } from "./types.js"
import type { LLMProvider } from "./llm/index.js"

function topic(overrides: Partial<Topic> = {}): Topic {
  return {
    topic_id: "topic_1",
    title: "Coffee Brewing",
    description: "Hosts compare pour-over and French press techniques.",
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

function provider(response: string | (() => string | Promise<string>)): LLMProvider {
  return {
    name: "mock",
    async complete() {
      return typeof response === "function" ? response() : response
    },
  }
}

function throwingProvider(message = "boom"): LLMProvider {
  return {
    name: "mock",
    async complete() {
      throw new Error(message)
    },
  }
}

describe("trimToWordBoundary", () => {
  it("returns text unchanged when shorter than max", () => {
    expect(trimToWordBoundary("hi there", 50)).toBe("hi there")
  })

  it("returns text unchanged when exactly max length", () => {
    expect(trimToWordBoundary("abcdefghij", 10)).toBe("abcdefghij")
  })

  it("cuts at last whitespace within the window and appends ellipsis", () => {
    // window of "hello world foo" with max=10 is "hello wor" (9 chars).
    // Last whitespace is at index 5, so we keep "hello" + "…".
    expect(trimToWordBoundary("hello world foo", 10)).toBe("hello…")
  })

  it("cuts at last whitespace when window ends mid-word", () => {
    // "the quick brown fox" with max=15: window "the quick brow"; last space
    // at index 9 → "the quick" + "…".
    expect(trimToWordBoundary("the quick brown fox", 15)).toBe("the quick…")
  })

  it("hard-truncates when no whitespace exists in the window", () => {
    expect(trimToWordBoundary("supercalifragilistic", 10)).toBe("supercali…")
  })

  it("returns empty string for non-positive max", () => {
    expect(trimToWordBoundary("anything", 0)).toBe("")
    expect(trimToWordBoundary("anything", -5)).toBe("")
  })

  it("strips trailing whitespace before the ellipsis", () => {
    // Force a window like "abc   "; final head should not have the spaces.
    expect(trimToWordBoundary("abc   defgh", 7)).toBe("abc…")
  })

  it("never returns longer than max characters", () => {
    const longText = "a".repeat(500)
    const out = trimToWordBoundary(longText, 200)
    expect(out.length).toBeLessThanOrEqual(200)
  })
})

describe("deterministicBrief", () => {
  it("formats normal topic as 'title: description'", () => {
    const t = topic({
      title: "AI News",
      description: "Some interesting model release.",
    })
    expect(deterministicBrief(t)).toBe(
      "AI News: Some interesting model release.",
    )
  })

  it("returns just the title when description is empty", () => {
    const t = topic({ title: "Solo Topic", description: "" })
    expect(deterministicBrief(t)).toBe("Solo Topic")
  })

  it("returns just the title when description is whitespace only", () => {
    const t = topic({ title: "Solo Topic", description: "   " })
    expect(deterministicBrief(t)).toBe("Solo Topic")
  })

  it("falls back to title-only ellipsis when title+colon exceeds 200 chars", () => {
    const longTitle = "x".repeat(250)
    const t = topic({ title: longTitle, description: "irrelevant" })
    const out = deterministicBrief(t)
    expect(out.length).toBeLessThanOrEqual(200)
    expect(out.endsWith("…")).toBe(true)
    // Should not contain ": irrelevant" because we used title-only fallback.
    expect(out).not.toContain("irrelevant")
  })

  it("trims at word boundary when combined string exceeds 200 chars", () => {
    const longDescription =
      "word ".repeat(60).trim() + " final-tail-that-should-be-cut"
    const t = topic({ title: "Topic", description: longDescription })
    const out = deterministicBrief(t)
    expect(out.length).toBeLessThanOrEqual(200)
    expect(out.startsWith("Topic: ")).toBe(true)
    expect(out.endsWith("…")).toBe(true)
  })

  it("never returns longer than 200 characters", () => {
    const t = topic({
      title: "T".repeat(100),
      description: "D".repeat(500),
    })
    expect(deterministicBrief(t).length).toBeLessThanOrEqual(200)
  })
})

describe("updateSummary", () => {
  const turns: Turn[] = [
    { speaker: "HOST_A", text: "Welcome to the show." },
    { speaker: "HOST_B", text: "Today we discuss coffee." },
  ]

  it("appends a new entry when provider returns a clean sentence", async () => {
    const p = provider("Hosts compared coffee brewing methods.")
    const next = await updateSummary(emptySummary(), topic(), turns, p)
    expect(next.topics_covered).toHaveLength(1)
    expect(next.topics_covered[0]).toEqual({
      topic_id: "topic_1",
      brief: "Hosts compared coffee brewing methods.",
    })
  })

  it("uses only the first non-empty trimmed line of a multiline response", async () => {
    const p = provider(
      "\n   \n   Hosts compared coffee brewing methods.   \nExtra line that should be ignored.\n",
    )
    const next = await updateSummary(emptySummary(), topic(), turns, p)
    expect(next.topics_covered[0]!.brief).toBe(
      "Hosts compared coffee brewing methods.",
    )
  })

  it("truncates a brief longer than 200 characters", async () => {
    const longSentence = "word ".repeat(60).trim() + " end"
    const p = provider(longSentence)
    const next = await updateSummary(emptySummary(), topic(), turns, p)
    const brief = next.topics_covered[0]!.brief
    expect(brief.length).toBeLessThanOrEqual(200)
    expect(brief.endsWith("…")).toBe(true)
  })

  it("falls back to deterministicBrief when provider throws", async () => {
    const p = throwingProvider()
    const t = topic({ title: "T", description: "D" })
    const next = await updateSummary(emptySummary(), t, turns, p)
    expect(next.topics_covered[0]!.brief).toBe("T: D")
  })

  it("falls back to deterministicBrief when provider returns empty", async () => {
    const p = provider("   \n\n   ")
    const t = topic({ title: "T", description: "D" })
    const next = await updateSummary(emptySummary(), t, turns, p)
    expect(next.topics_covered[0]!.brief).toBe("T: D")
  })

  it("caps topics_covered at 5, dropping the oldest when adding a new one", async () => {
    const existing: ShowSummary = {
      topics_covered: [
        { topic_id: "old_a", brief: "old a brief" },
        { topic_id: "old_b", brief: "old b brief" },
        { topic_id: "old_c", brief: "old c brief" },
        { topic_id: "old_d", brief: "old d brief" },
        { topic_id: "old_e", brief: "old e brief" },
      ],
      show_tone: "playful",
      running_jokes: ["joke_one"],
    }
    const p = provider("Brand new brief.")
    const next = await updateSummary(
      existing,
      topic({ topic_id: "new_one" }),
      turns,
      p,
    )
    expect(next.topics_covered).toHaveLength(5)
    expect(next.topics_covered.map((t) => t.topic_id)).toEqual([
      "old_b",
      "old_c",
      "old_d",
      "old_e",
      "new_one",
    ])
  })

  it("replaces an existing entry's brief when topic_id already covered", async () => {
    const existing: ShowSummary = {
      topics_covered: [
        { topic_id: "topic_1", brief: "first take" },
        { topic_id: "other", brief: "other brief" },
      ],
      show_tone: "",
      running_jokes: [],
    }
    const p = provider("Updated brief.")
    const next = await updateSummary(existing, topic(), turns, p)
    expect(next.topics_covered).toHaveLength(2)
    expect(next.topics_covered[0]).toEqual({
      topic_id: "topic_1",
      brief: "Updated brief.",
    })
    expect(next.topics_covered[1]).toEqual({
      topic_id: "other",
      brief: "other brief",
    })
  })

  it("does not modify show_tone or running_jokes", async () => {
    const existing: ShowSummary = {
      topics_covered: [],
      show_tone: "warm and curious",
      running_jokes: ["bit_about_pour_over"],
    }
    const p = provider("Some brief.")
    const next = await updateSummary(existing, topic(), turns, p)
    expect(next.show_tone).toBe("warm and curious")
    expect(next.running_jokes).toEqual(["bit_about_pour_over"])
  })

  it("does not mutate the original showSummary", async () => {
    const existing: ShowSummary = {
      topics_covered: [{ topic_id: "preexisting", brief: "kept" }],
      show_tone: "calm",
      running_jokes: ["bit"],
    }
    const beforeCovered = existing.topics_covered.slice()
    const beforeJokes = existing.running_jokes.slice()
    const beforeTone = existing.show_tone

    const p = provider("New brief.")
    const next = await updateSummary(existing, topic(), turns, p)

    expect(existing.topics_covered).toEqual(beforeCovered)
    expect(existing.running_jokes).toEqual(beforeJokes)
    expect(existing.show_tone).toBe(beforeTone)
    // And the returned object is a new reference.
    expect(next).not.toBe(existing)
    expect(next.topics_covered).not.toBe(existing.topics_covered)
  })

  it("passes the [[SUMMARY_REQUEST]] marker to the provider", async () => {
    let capturedUserContent = ""
    const p: LLMProvider = {
      name: "mock",
      async complete(messages) {
        capturedUserContent = messages
          .filter((m) => m.role === "user")
          .map((m) => m.content)
          .join("\n")
        return "ok"
      },
    }
    await updateSummary(emptySummary(), topic(), turns, p)
    expect(capturedUserContent).toContain("[[SUMMARY_REQUEST]]")
    expect(capturedUserContent).toContain("Coffee Brewing")
  })
})
