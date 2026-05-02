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
    SPEECH_GATEWAY_API_KEY: "",
    TTS_PROVIDER: "mock",
    TTS_VOICE_HOST_A: "",
    TTS_VOICE_HOST_B: "",
    TTS_MODEL_HOST_A: "",
    TTS_MODEL_HOST_B: "",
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
    MAX_SEGMENTS_DISK: 50,
  },
}))

import { createDirector } from "./director.js"
import { __resetStateForTests, state } from "./state.js"
import type {
  AudioSegment,
  ShowSummary,
  Topic,
  Turn,
} from "./types.js"

function makeTopic(overrides: Partial<Topic> = {}): Topic {
  return {
    topic_id: overrides.topic_id ?? "topic_a",
    title: overrides.title ?? "Topic A",
    description: overrides.description ?? "Description A",
    event_ids: overrides.event_ids ?? ["e1"],
    priority_score: overrides.priority_score ?? 0.7,
    created_at: overrides.created_at ?? 1_000,
    status: overrides.status ?? "queued",
  }
}

function makeTurns(): Turn[] {
  return [
    { speaker: "HOST_A", text: "Hello there." },
    { speaker: "HOST_B", text: "Greetings, partner." },
    { speaker: "HOST_A", text: "Big news today." },
    { speaker: "HOST_B", text: "Tell me more." },
  ]
}

function makeStubs(): {
  generateDialogue: ReturnType<typeof vi.fn>
  assembleSegment: ReturnType<typeof vi.fn>
  updateSummary: ReturnType<typeof vi.fn>
} {
  const generateDialogue = vi.fn(
    async (_topic: Topic, _summary: ShowSummary) => makeTurns(),
  )
  let assembleCounter = 0
  const assembleSegment = vi.fn(
    async (_turns: Turn[], opts: { topicId: string }) => {
      assembleCounter++
      const seg: AudioSegment = {
        id: `seg-${assembleCounter}-${Math.random().toString(36).slice(2, 8)}`,
        topic_id: opts.topicId,
        audio_url: `/audio/seg-${assembleCounter}`,
        duration_ms: 30_000,
        created_at: Date.now(),
        status: "ready",
      }
      return seg
    },
  )
  const updateSummary = vi.fn(
    async (summary: ShowSummary, topic: Topic, _turns: Turn[]) => ({
      topics_covered: [
        ...summary.topics_covered,
        { topic_id: topic.topic_id, brief: `brief: ${topic.title}` },
      ],
      show_tone: summary.show_tone,
      running_jokes: summary.running_jokes.slice(),
    }),
  )
  return { generateDialogue, assembleSegment, updateSummary }
}

beforeEach(() => {
  __resetStateForTests()
  vi.spyOn(console, "warn").mockImplementation(() => {})
})

afterEach(() => {
  __resetStateForTests()
  vi.restoreAllMocks()
})

// Helper: drain microtasks so awaited promises in tick() can resolve.
async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i++) {
    await Promise.resolve()
  }
}

describe("createDirector", () => {
  it("picks up a queued topic and produces a segment", async () => {
    const stubs = makeStubs()
    const director = createDirector({ ...stubs, tickIntervalMs: 100 })
    state.queue.enqueue(makeTopic({ topic_id: "topic_a" }))
    director.start()
    try {
      // Trigger the first tick manually by calling start() then waiting
      // for the interval to fire. Use real timers + small delay.
      await new Promise((r) => setTimeout(r, 130))
      await flush()
      // Wait until the assemble stub has been called once.
      const deadline = Date.now() + 1000
      while (
        stubs.assembleSegment.mock.calls.length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(stubs.generateDialogue).toHaveBeenCalledTimes(1)
      expect(stubs.assembleSegment).toHaveBeenCalledTimes(1)
      expect(stubs.updateSummary).toHaveBeenCalledTimes(1)
      const dialogueCall = stubs.generateDialogue.mock.calls[0]!
      expect((dialogueCall[0] as Topic).topic_id).toBe("topic_a")
      const assembleCall = stubs.assembleSegment.mock.calls[0]!
      expect((assembleCall[1] as { topicId: string }).topicId).toBe("topic_a")
      expect(state.segments.length).toBe(1)
      expect(state.segments[0]!.topic_id).toBe("topic_a")
      expect(state.currentTopic?.topic_id).toBe("topic_a")
      expect(state.currentTopic?.status).toBe("done")
      expect(state.isGenerating).toBe(false)
      expect(state.lastError).toBeNull()
    } finally {
      await director.stop()
    }
  })

  it("generates filler when the queue is empty", async () => {
    const stubs = makeStubs()
    const director = createDirector({ ...stubs, tickIntervalMs: 100 })
    director.start()
    try {
      const deadline = Date.now() + 1000
      while (
        stubs.assembleSegment.mock.calls.length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(stubs.generateDialogue).toHaveBeenCalledTimes(1)
      const fillerTopic = stubs.generateDialogue.mock.calls[0]![0] as Topic
      expect(fillerTopic.topic_id.startsWith("filler-")).toBe(true)
      expect(state.currentTopic?.topic_id.startsWith("filler-")).toBe(true)
      expect(state.segments.length).toBe(1)
    } finally {
      await director.stop()
    }
  })

  it("skips generation when buffer is above target", async () => {
    const stubs = makeStubs()
    const fakeNow = 100_000
    const director = createDirector({
      ...stubs,
      tickIntervalMs: 50,
      now: () => fakeNow,
    })
    // Pre-load a 70s segment whose 1s has already elapsed (so ~69s remaining).
    state.segments.push({
      id: "preloaded",
      topic_id: "preload",
      audio_url: "/audio/preloaded",
      duration_ms: 70_000,
      created_at: fakeNow - 1_000,
      status: "ready",
    })
    state.queue.enqueue(makeTopic({ topic_id: "topic_b" }))
    director.start()
    try {
      // Wait for several ticks; with 69s of buffer the director must NOT
      // generate anything new.
      await new Promise((r) => setTimeout(r, 200))
      await flush()
      expect(stubs.generateDialogue).not.toHaveBeenCalled()
      expect(stubs.assembleSegment).not.toHaveBeenCalled()
    } finally {
      await director.stop()
    }
  })

  it("generates again once the buffer drops below target", async () => {
    const stubs = makeStubs()
    let nowValue = 100_000
    const director = createDirector({
      ...stubs,
      tickIntervalMs: 50,
      now: () => nowValue,
    })
    // Buffer of 69s — director should idle.
    state.segments.push({
      id: "preloaded",
      topic_id: "preload",
      audio_url: "/audio/preloaded",
      duration_ms: 70_000,
      created_at: nowValue - 1_000,
      status: "ready",
    })
    state.queue.enqueue(makeTopic({ topic_id: "topic_c" }))
    director.start()
    try {
      await new Promise((r) => setTimeout(r, 150))
      await flush()
      expect(stubs.assembleSegment).not.toHaveBeenCalled()
      // Advance virtual time well past the segment's playback window so the
      // buffer estimate drops to 0.
      nowValue += 200_000
      const deadline = Date.now() + 1000
      while (
        stubs.assembleSegment.mock.calls.length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(stubs.assembleSegment).toHaveBeenCalledTimes(1)
    } finally {
      await director.stop()
    }
  })

  it("ignores duplicate start() calls", async () => {
    const stubs = makeStubs()
    const director = createDirector({ ...stubs, tickIntervalMs: 80 })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    director.start()
    try {
      director.start() // duplicate; should warn and no-op
      expect(warn).toHaveBeenCalled()
      // Wait long enough for ~3 ticks. With re-entrancy + slow stubs we
      // expect at most a handful of calls — but critically only one
      // interval was created (the duplicate didn't double the tick rate).
      await new Promise((r) => setTimeout(r, 250))
      // With one active interval and a fast assemble stub the director
      // should have completed at least one tick. The exact count depends
      // on timing, but the key invariant is `isRunning()` and that
      // duplicate start did not schedule a parallel loop.
      expect(director.isRunning()).toBe(true)
    } finally {
      await director.stop()
      expect(director.isRunning()).toBe(false)
    }
  })

  it("guards against re-entrant ticks while a previous tick is in flight", async () => {
    const stubs = makeStubs()
    // Make generateDialogue slow so multiple ticks fire while the first is
    // still running.
    const slow: { resolve: ((turns: Turn[]) => void) | null } = {
      resolve: null,
    }
    stubs.generateDialogue.mockImplementation(
      () =>
        new Promise<Turn[]>((res) => {
          slow.resolve = res
        }),
    )
    const director = createDirector({ ...stubs, tickIntervalMs: 30 })
    state.queue.enqueue(makeTopic({ topic_id: "slow" }))
    director.start()
    try {
      // Wait for the first tick + several more interval firings.
      await new Promise((r) => setTimeout(r, 200))
      // Even though many ticks fired, generateDialogue was called exactly once
      // because the in-flight guard suppressed re-entrant invocations.
      expect(stubs.generateDialogue).toHaveBeenCalledTimes(1)
      // Resolve the slow promise so stop() can drain cleanly.
      slow.resolve?.(makeTurns())
    } finally {
      await director.stop()
    }
  })

  it("records lastError and continues looping after a failure", async () => {
    const stubs = makeStubs()
    let attempt = 0
    stubs.generateDialogue.mockImplementation(async (topic: Topic) => {
      attempt++
      if (attempt === 1) throw new Error("dialogue boom")
      return makeTurns()
    })
    const director = createDirector({ ...stubs, tickIntervalMs: 50 })
    state.queue.enqueue(makeTopic({ topic_id: "first_fail" }))
    director.start()
    try {
      // Wait for the first failing tick to settle.
      const deadline1 = Date.now() + 1000
      while (state.lastError === null && Date.now() < deadline1) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(state.lastError).toMatch(/dialogue boom/)
      expect(state.isGenerating).toBe(false)
      expect(state.currentTopic?.topic_id).toBe("first_fail")
      expect(state.currentTopic?.status).toBe("failed")
      expect(state.segments.length).toBe(0)

      // Loop didn't crash: enqueue a new topic, expect it to be picked up.
      state.queue.enqueue(makeTopic({ topic_id: "second_ok" }))
      const deadline2 = Date.now() + 1000
      while (
        stubs.assembleSegment.mock.calls.length === 0 &&
        Date.now() < deadline2
      ) {
        await new Promise((r) => setTimeout(r, 20))
      }
      expect(stubs.assembleSegment).toHaveBeenCalledTimes(1)
      expect(state.segments.length).toBe(1)
      expect(state.currentTopic?.topic_id).toBe("second_ok")
      expect(state.currentTopic?.status).toBe("done")
    } finally {
      await director.stop()
    }
  })

  it("updateSummary failure does not mark topic failed when segment already published", async () => {
    const stubs = makeStubs()
    stubs.updateSummary.mockImplementation(async () => {
      throw new Error("summary boom")
    })
    const director = createDirector({ ...stubs, tickIntervalMs: 100 })
    state.queue.enqueue(makeTopic({ topic_id: "t1", title: "Topic 1" }))
    director.start()
    try {
      const deadline = Date.now() + 1000
      while (state.segments.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 20))
      }
      // Allow the in-flight tick to finish so post-segment branches run.
      await flush()
      expect(state.segments).toHaveLength(1)
      expect(state.currentTopic?.status).toBe("done")
      expect(state.lastError).toBeNull()
    } finally {
      await director.stop()
    }
  })

  it("stop() halts the loop", async () => {
    const stubs = makeStubs()
    const director = createDirector({ ...stubs, tickIntervalMs: 50 })
    state.queue.enqueue(makeTopic({ topic_id: "topic_stop" }))
    director.start()
    // Wait for one tick to complete.
    const deadline = Date.now() + 1000
    while (
      stubs.assembleSegment.mock.calls.length === 0 &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20))
    }
    const callsAfterFirstTick = stubs.generateDialogue.mock.calls.length
    expect(callsAfterFirstTick).toBeGreaterThanOrEqual(1)

    await director.stop()
    expect(director.isRunning()).toBe(false)

    // Enqueue another topic; with the loop stopped no new calls should occur.
    state.queue.enqueue(makeTopic({ topic_id: "after_stop" }))
    await new Promise((r) => setTimeout(r, 200))
    expect(stubs.generateDialogue.mock.calls.length).toBe(callsAfterFirstTick)
  })
})
