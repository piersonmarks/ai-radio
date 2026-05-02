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

import { startClassifierLoop } from "./classifier.js"
import { __resetStateForTests, pushUnprocessedEvent, state } from "./state.js"
import type { Event } from "./types.js"
import type { LLMProvider } from "./llm/index.js"

function evt(id: string): Event {
  return { id, source: "test", timestamp: 0, content: `event ${id}` }
}

// A provider that returns a single topic referencing all input events.
function makeStubProvider(): LLMProvider & { calls: number } {
  const p = {
    name: "mock" as const,
    calls: 0,
    async complete(messages: { role: string; content: string }[]) {
      p.calls++
      // Extract ids from the user prompt (same heuristic the mock uses).
      const userText = messages
        .filter((m) => m.role === "user")
        .map((m) => m.content)
        .join("\n")
      const ids = new Set<string>()
      const re = /["']id["']\s*:\s*["']([^"']+)["']/g
      let m: RegExpExecArray | null
      while ((m = re.exec(userText)) !== null) ids.add(m[1]!)
      return JSON.stringify([
        {
          topic_id: "loop_topic",
          title: "Loop Topic",
          description: "",
          event_ids: Array.from(ids),
          priority_score: 0.5,
        },
      ])
    },
  }
  return p
}

beforeEach(() => {
  __resetStateForTests()
})
afterEach(() => {
  __resetStateForTests()
})

// We use a short tick interval and real timers; assertions wait for the
// in-flight classification to drain via a small polling helper.
async function waitFor<T>(
  pred: () => T,
  timeoutMs = 1000,
  pollMs = 10,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const v = pred()
    if (v) return v
    if (Date.now() > deadline) {
      throw new Error("waitFor: timeout")
    }
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

describe("startClassifierLoop", () => {
  it("triggers classification when unprocessed event count >= 10", async () => {
    const provider = makeStubProvider()
    // Tick every 20ms so the test runs quickly.
    const loop = startClassifierLoop({ provider, tickMs: 20 })
    try {
      for (let i = 0; i < 10; i++) pushUnprocessedEvent(evt(`e${i}`))
      await waitFor(() => provider.calls >= 1)
      // After the call settles: events processed, topic enqueued.
      await waitFor(() => state.unprocessedEvents.length === 0)
      expect(state.queue.size()).toBe(1)
      expect(state.queue.toArray()[0]!.topic_id).toBe("loop_topic")
      expect(state.lastError).toBeNull()
    } finally {
      loop.stop()
    }
  })

  it("does NOT trigger when fewer than 10 events and < 30s have elapsed", async () => {
    const provider = makeStubProvider()
    const loop = startClassifierLoop({ provider, tickMs: 20 })
    try {
      pushUnprocessedEvent(evt("only-one"))
      // Wait long enough for several ticks but well under 30s.
      await new Promise((r) => setTimeout(r, 120))
      expect(provider.calls).toBe(0)
      expect(state.unprocessedEvents.length).toBe(1)
    } finally {
      loop.stop()
    }
  })

  it("records lastError and leaves events unprocessed when classification throws", async () => {
    const failing: LLMProvider = {
      name: "mock",
      async complete() {
        return "not json{"
      },
    }
    const loop = startClassifierLoop({ provider: failing, tickMs: 20 })
    try {
      // Suppress the warn log noise from the loop's catch block.
      vi.spyOn(console, "warn").mockImplementation(() => {})
      for (let i = 0; i < 10; i++) pushUnprocessedEvent(evt(`x${i}`))
      await waitFor(() => state.lastError !== null)
      expect(state.lastError).toMatch(/classifier/)
      expect(state.unprocessedEvents.length).toBe(10)
      expect(state.queue.size()).toBe(0)
    } finally {
      loop.stop()
    }
  })
})
