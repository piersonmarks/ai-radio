import type { AudioSegment, Event, ShowSummary, Topic } from "./types.js"
import { PriorityQueue } from "./priorityQueue.js"
import { config } from "./config.js"

const MAX_DONE_TOPICS = 20
const MAX_SEGMENTS = 50

export type AppState = {
  unprocessedEvents: Event[]
  processedEventIds: Set<string>
  queue: PriorityQueue
  currentTopic: Topic | null
  doneTopics: Topic[]
  showSummary: ShowSummary
  segments: AudioSegment[]
  isGenerating: boolean
  lastError: string | null
}

function emptyShowSummary(): ShowSummary {
  return { topics_covered: [], show_tone: "", running_jokes: [] }
}

export const state: AppState = {
  unprocessedEvents: [],
  processedEventIds: new Set<string>(),
  queue: new PriorityQueue(),
  currentTopic: null,
  doneTopics: [],
  showSummary: emptyShowSummary(),
  segments: [],
  isGenerating: false,
  lastError: null,
}

/**
 * Append an event to the unprocessed buffer, dropping oldest events when the
 * configured retention cap (config.MAX_RETAINED_EVENTS) would be exceeded.
 */
export function pushUnprocessedEvent(e: Event): void {
  state.unprocessedEvents.push(e)
  const cap = config.MAX_RETAINED_EVENTS
  if (state.unprocessedEvents.length > cap) {
    state.unprocessedEvents.splice(
      0,
      state.unprocessedEvents.length - cap,
    )
  }
}

/**
 * Move events from the unprocessed buffer into the processed-id set. Idempotent.
 */
export function markEventsProcessed(ids: string[]): void {
  if (ids.length === 0) return
  const idSet = new Set(ids)
  for (const id of idSet) state.processedEventIds.add(id)
  state.unprocessedEvents = state.unprocessedEvents.filter(
    (e) => !idSet.has(e.id),
  )
}

/**
 * Append a generated audio segment, capping retention at MAX_SEGMENTS.
 */
export function appendSegment(s: AudioSegment): void {
  state.segments.push(s)
  if (state.segments.length > MAX_SEGMENTS) {
    state.segments.splice(0, state.segments.length - MAX_SEGMENTS)
  }
}

/**
 * Snapshot for GET /state. Field names are snake_case to match the public API.
 */
export function snapshotState(): {
  current_topic: Topic | null
  upcoming: Topic[]
  show_summary: ShowSummary
  segments: AudioSegment[]
  is_generating: boolean
  last_error: string | null
} {
  return {
    current_topic: state.currentTopic,
    upcoming: state.queue.toArray(),
    show_summary: state.showSummary,
    segments: state.segments.slice(),
    is_generating: state.isGenerating,
    last_error: state.lastError,
  }
}

// Exported for tests that need to reset between cases.
export function __resetStateForTests(): void {
  state.unprocessedEvents = []
  state.processedEventIds = new Set<string>()
  state.queue = new PriorityQueue()
  state.currentTopic = null
  state.doneTopics = []
  state.showSummary = emptyShowSummary()
  state.segments = []
  state.isGenerating = false
  state.lastError = null
}

export const __internals = { MAX_DONE_TOPICS, MAX_SEGMENTS }
