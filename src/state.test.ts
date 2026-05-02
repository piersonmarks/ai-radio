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
    // Use a small cap so the test is fast and obvious.
    MAX_RETAINED_EVENTS: 5,
  },
}))

import {
  __resetStateForTests,
  appendSegment,
  markEventsProcessed,
  pushUnprocessedEvent,
  snapshotState,
  state,
} from "./state.js"
import type { AudioSegment, Event } from "./types.js"

function evt(id: string, timestamp = 0): Event {
  return {
    id,
    source: "manual",
    timestamp,
    content: `event ${id}`,
  }
}

function seg(id: string): AudioSegment {
  return {
    id,
    topic_id: "t1",
    audio_url: `/audio/${id}`,
    duration_ms: 5000,
    created_at: 0,
    status: "ready",
  }
}

beforeEach(() => {
  __resetStateForTests()
})

afterEach(() => {
  __resetStateForTests()
})

describe("pushUnprocessedEvent", () => {
  it("enforces config.MAX_RETAINED_EVENTS by dropping oldest events on overflow", () => {
    // mocked cap is 5
    for (let i = 0; i < 8; i++) {
      pushUnprocessedEvent(evt(`e${i}`, i))
    }
    expect(state.unprocessedEvents.length).toBe(5)
    // oldest three (e0, e1, e2) should have been dropped
    expect(state.unprocessedEvents.map((e) => e.id)).toEqual([
      "e3",
      "e4",
      "e5",
      "e6",
      "e7",
    ])
  })

  it("does not drop events when under the cap", () => {
    pushUnprocessedEvent(evt("e1"))
    pushUnprocessedEvent(evt("e2"))
    expect(state.unprocessedEvents.map((e) => e.id)).toEqual(["e1", "e2"])
  })
})

describe("markEventsProcessed", () => {
  it("moves IDs from unprocessedEvents into processedEventIds", () => {
    pushUnprocessedEvent(evt("e1"))
    pushUnprocessedEvent(evt("e2"))
    pushUnprocessedEvent(evt("e3"))

    markEventsProcessed(["e1", "e3"])

    expect(state.unprocessedEvents.map((e) => e.id)).toEqual(["e2"])
    expect(state.processedEventIds.has("e1")).toBe(true)
    expect(state.processedEventIds.has("e3")).toBe(true)
    expect(state.processedEventIds.has("e2")).toBe(false)
  })

  it("is a no-op for an empty id list", () => {
    pushUnprocessedEvent(evt("e1"))
    markEventsProcessed([])
    expect(state.unprocessedEvents.length).toBe(1)
    expect(state.processedEventIds.size).toBe(0)
  })

  it("handles ids that don't exist in unprocessedEvents gracefully", () => {
    pushUnprocessedEvent(evt("e1"))
    markEventsProcessed(["nonexistent"])
    expect(state.unprocessedEvents.map((e) => e.id)).toEqual(["e1"])
    expect(state.processedEventIds.has("nonexistent")).toBe(true)
  })
})

describe("appendSegment", () => {
  it("retains only the most recent 50 when 60 are pushed", () => {
    for (let i = 0; i < 60; i++) {
      appendSegment(seg(`s${i}`))
    }
    expect(state.segments.length).toBe(50)
    expect(state.segments[0]!.id).toBe("s10")
    expect(state.segments[49]!.id).toBe("s59")
  })
})

describe("snapshotState", () => {
  it("returns the exact snake_case empty-state shape on a fresh state", () => {
    const snap = snapshotState()
    expect(snap).toEqual({
      current_topic: null,
      upcoming: [],
      show_summary: {
        topics_covered: [],
        show_tone: "",
        running_jokes: [],
      },
      segments: [],
      is_generating: false,
      last_error: null,
    })
  })

  it("reflects current_topic, upcoming, and segments mutations", () => {
    state.currentTopic = {
      topic_id: "current",
      title: "T",
      description: "D",
      event_ids: [],
      priority_score: 1,
      created_at: 0,
      status: "playing",
    }
    state.queue.enqueue({
      topic_id: "next",
      title: "Next",
      description: "Next desc",
      event_ids: [],
      priority_score: 0.7,
      created_at: 0,
      status: "queued",
    })
    appendSegment(seg("s1"))
    state.isGenerating = true
    state.lastError = "boom"

    const snap = snapshotState()
    expect(snap.current_topic?.topic_id).toBe("current")
    expect(snap.upcoming.map((t) => t.topic_id)).toEqual(["next"])
    expect(snap.segments.map((s) => s.id)).toEqual(["s1"])
    expect(snap.is_generating).toBe(true)
    expect(snap.last_error).toBe("boom")
  })
})
