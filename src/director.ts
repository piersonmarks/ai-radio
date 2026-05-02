/**
 * Show director loop (Task 8).
 *
 * Drives the live show:
 *   1. Decay queue priorities every tick.
 *   2. Estimate buffered audio ahead. If >= TARGET_BUFFER_MS, skip — the show
 *      already has enough audio queued. If < LOW_WATER_BUFFER_MS we generate
 *      the next segment.
 *   3. Pick a topic: dequeue the highest-priority queued topic, OR if the
 *      queue is empty synthesize a "filler" topic from the running show
 *      summary so audio keeps flowing.
 *   4. Generate dialogue → assemble audio segment → append → update summary.
 *   5. On error: record state.lastError, mark the topic failed, keep looping.
 *
 * Re-entrancy: a single in-flight flag prevents overlapping ticks. Calling
 * start() twice is a no-op (warns and returns).
 *
 * Buffer math: time-based approximation that self-corrects. We sum the
 * remaining playback time of any "ready" or "playing" segments, treating
 * created_at as the start time. Naive but stable for v1; the cap on
 * state.segments (50) keeps it bounded.
 */

import type { AudioSegment, ShowSummary, Topic, Turn } from "./types.js"
import { state, appendSegment } from "./state.js"
import { generateDialogue as defaultGenerateDialogue } from "./dialogue.js"
import { assembleSegment as defaultAssembleSegment } from "./audio/assembler.js"
import { updateSummary as defaultUpdateSummary } from "./summary.js"

const TARGET_BUFFER_MS = 60_000
const LOW_WATER_BUFFER_MS = 20_000
const DEFAULT_TICK_MS = 2_000

export type Director = {
  start(): void
  stop(): Promise<void>
  isRunning(): boolean
}

export type DirectorDeps = {
  generateDialogue: (topic: Topic, summary: ShowSummary) => Promise<Turn[]>
  assembleSegment: (
    turns: Turn[],
    opts: { topicId: string },
  ) => Promise<AudioSegment>
  updateSummary: (
    summary: ShowSummary,
    topic: Topic,
    turns: Turn[],
  ) => Promise<ShowSummary>
  now: () => number
  tickIntervalMs: number
}

/**
 * Estimate how much "ready" audio is buffered ahead, in ms. A segment counts
 * for whatever portion of its duration hasn't yet elapsed since
 * `created_at`. Anything older than `created_at + duration_ms` is treated
 * as already played (from the server's POV).
 */
export function bufferedMs(
  segments: AudioSegment[],
  now: number,
): number {
  let sum = 0
  for (const s of segments) {
    if (s.status !== "ready" && s.status !== "playing") continue
    const playEndAt = s.created_at + s.duration_ms
    if (playEndAt <= now) continue
    sum += playEndAt - now
  }
  return sum
}

function makeFillerTopic(summary: ShowSummary, now: number): Topic {
  // Prefer a recent covered topic title for a touch of continuity. Fall back
  // to a generic title when the show summary is still empty.
  const recent = summary.topics_covered
  let title = "Quick break"
  let description = "Filler segment from running banter."
  if (recent.length > 0) {
    const pick = recent[Math.floor(Math.random() * recent.length)]!
    title = `Callback: ${pick.brief.slice(0, 80)}`
    description =
      "Riff briefly on a recent topic to bridge to the next segment."
  }
  return {
    topic_id: `filler-${Math.random().toString(36).slice(2, 9)}`,
    title,
    description,
    event_ids: [],
    priority_score: 0.1,
    created_at: now,
    status: "playing",
  }
}

export function createDirector(deps: Partial<DirectorDeps> = {}): Director {
  const generateDialogue = deps.generateDialogue ?? defaultGenerateDialogue
  const assembleSegment = deps.assembleSegment ?? defaultAssembleSegment
  const updateSummary = deps.updateSummary ?? defaultUpdateSummary
  const now = deps.now ?? (() => Date.now())
  const tickIntervalMs = deps.tickIntervalMs ?? DEFAULT_TICK_MS

  let handle: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<void> | null = null

  async function tick(): Promise<void> {
    state.queue.decay(now())

    const buffer = bufferedMs(state.segments, now())
    if (buffer >= TARGET_BUFFER_MS) {
      return
    }
    // We don't gate on LOW_WATER specifically — anything below TARGET is fair
    // game to fill. The director will idle once buffer climbs past target.
    void LOW_WATER_BUFFER_MS

    // Pick a topic. Dequeue if available; else synthesize filler.
    let topic: Topic
    const dequeued = state.queue.dequeue()
    if (dequeued) {
      dequeued.status = "playing"
      topic = dequeued
    } else {
      topic = makeFillerTopic(state.showSummary, now())
    }
    state.currentTopic = topic
    state.isGenerating = true
    state.lastError = null

    try {
      const turns = await generateDialogue(topic, state.showSummary)
      if (!Array.isArray(turns) || turns.length === 0) {
        throw new Error("dialogue produced no turns")
      }
      const segment = await assembleSegment(turns, { topicId: topic.topic_id })
      appendSegment(segment)
      // Summary update failure must not undo a successful segment: the
      // audio is already published and playable. Log and move on rather
      // than marking the topic failed (which would contradict state).
      try {
        state.showSummary = await updateSummary(
          state.showSummary,
          topic,
          turns,
        )
      } catch (e) {
        // eslint-disable-next-line no-console
        console.warn(
          `[director] updateSummary failed for ${topic.topic_id}: ${(e as Error)?.message ?? String(e)}`,
        )
        // Do not set state.lastError or topic.status — the segment is out.
      }
      topic.status = "done"
      state.lastError = null
    } catch (err) {
      const message = (err as Error)?.message ?? String(err)
      // eslint-disable-next-line no-console
      console.warn(
        `[director] topic "${topic.topic_id}" failed: ${message}`,
      )
      state.lastError = `${topic.title}: ${message}`
      topic.status = "failed"
    } finally {
      state.isGenerating = false
    }
  }

  function scheduleTick(): void {
    if (inFlight) return
    inFlight = tick().finally(() => {
      inFlight = null
    })
  }

  return {
    start() {
      if (handle !== null) {
        // eslint-disable-next-line no-console
        console.warn("[director] start() called while already running; ignoring")
        return
      }
      handle = setInterval(scheduleTick, tickIntervalMs)
    },
    async stop() {
      if (handle !== null) {
        clearInterval(handle)
        handle = null
      }
      if (inFlight) {
        try {
          await inFlight
        } catch {
          // tick() already swallows errors; nothing to do.
        }
      }
    },
    isRunning() {
      return handle !== null
    },
  }
}
