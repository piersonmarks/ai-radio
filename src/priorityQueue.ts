import type { Topic } from "./types.js"

/**
 * In-memory priority queue for Topics.
 *
 * - Highest `priority_score` first (ties broken by older `created_at`).
 * - Merges by exact `topic_id` on enqueue.
 * - Decays scores by 0.9 ** minutes_since_last_decay; drops topics below 0.05
 *   unless their status is "playing".
 * - Hard-capped by `maxSize` (default 100): when full, the lowest-priority
 *   topic is evicted to make room.
 */

export type PriorityQueueOptions = {
  maxSize?: number
  /**
   * Initial timestamp for the decay baseline. Defaults to Date.now().
   * Useful for deterministic tests.
   */
  now?: number
}

const DEFAULT_MAX_SIZE = 100
const DECAY_PER_MINUTE = 0.9
const DROP_THRESHOLD = 0.05
const PRIORITY_BUMP_ON_MERGE = 0.1
const MS_PER_MINUTE = 60_000

export class PriorityQueue {
  private topics: Topic[] = []
  private readonly maxSize: number
  private lastDecayAt: number

  constructor(options: PriorityQueueOptions = {}) {
    this.maxSize = options.maxSize ?? DEFAULT_MAX_SIZE
    this.lastDecayAt = options.now ?? Date.now()
  }

  /**
   * Insert a topic, or merge with an existing entry that shares its topic_id.
   *
   * Merge rules (v1):
   *   - event_ids: union, deduped, existing order preserved
   *   - priority_score: min(1, max(existing, incoming) + 0.1)
   *   - created_at: keep older (smaller)
   *   - status: keep existing if "playing"/"done"/"failed", else prefer "queued"
   *   - title/description: keep existing (don't overwrite)
   */
  enqueue(topic: Topic): void {
    const existingIndex = this.topics.findIndex(
      (t) => t.topic_id === topic.topic_id,
    )

    if (existingIndex >= 0) {
      const existing = this.topics[existingIndex]!
      this.topics[existingIndex] = mergeTopics(existing, topic)
      return
    }

    this.topics.push(topic)

    // Enforce maxSize cap by evicting the lowest-priority topic.
    if (this.topics.length > this.maxSize) {
      this.sortDescending()
      // Drop the tail (lowest priority). If multiple ties, the sort already
      // pushed the youngest to the back, which is what we want.
      this.topics.length = this.maxSize
    }
  }

  /**
   * Remove and return the highest-priority topic. Returns undefined if empty.
   */
  dequeue(): Topic | undefined {
    if (this.topics.length === 0) return undefined
    this.sortDescending()
    return this.topics.shift()
  }

  /**
   * Return up to `n` highest-priority topics without removing them.
   */
  peek(n = 1): Topic[] {
    if (this.topics.length === 0) return []
    this.sortDescending()
    return this.topics.slice(0, Math.max(0, n))
  }

  /**
   * Apply exponential decay to every topic's `priority_score` based on the
   * number of minutes elapsed since the previous decay() call. Topics that
   * fall below 0.05 are removed unless their status is "playing".
   *
   * The first call after construction will use construction-time as the
   * baseline. Calls with non-positive elapsed time are no-ops (so callers
   * can invoke this on a tight interval safely).
   */
  decay(now: number = Date.now()): void {
    const elapsedMs = now - this.lastDecayAt
    if (elapsedMs <= 0) return

    const minutes = elapsedMs / MS_PER_MINUTE
    const factor = DECAY_PER_MINUTE ** minutes

    this.topics = this.topics.filter((t) => {
      t.priority_score = t.priority_score * factor
      if (t.priority_score < DROP_THRESHOLD && t.status !== "playing") {
        return false
      }
      return true
    })

    this.lastDecayAt = now
  }

  size(): number {
    return this.topics.length
  }

  /**
   * Snapshot of all queued topics, highest priority first. Safe for /state.
   */
  toArray(): Topic[] {
    this.sortDescending()
    // Return a shallow copy so callers can't mutate internal state.
    return this.topics.slice()
  }

  private sortDescending(): void {
    this.topics.sort((a, b) => {
      if (b.priority_score !== a.priority_score) {
        return b.priority_score - a.priority_score
      }
      return a.created_at - b.created_at
    })
  }
}

function mergeTopics(existing: Topic, incoming: Topic): Topic {
  const event_ids = unionPreserveOrder(existing.event_ids, incoming.event_ids)
  const priority_score = Math.min(
    1,
    Math.max(existing.priority_score, incoming.priority_score) +
      PRIORITY_BUMP_ON_MERGE,
  )
  const created_at = Math.min(existing.created_at, incoming.created_at)
  const status = mergeStatus(existing.status, incoming.status)
  return {
    topic_id: existing.topic_id,
    title: existing.title,
    description: existing.description,
    event_ids,
    priority_score,
    created_at,
    status,
  }
}

function unionPreserveOrder(a: string[], b: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of a) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  for (const id of b) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function mergeStatus(existing: Topic["status"], incoming: Topic["status"]): Topic["status"] {
  // Sticky: don't get knocked out of these terminal/active states.
  if (existing === "playing" || existing === "done" || existing === "failed") {
    return existing
  }
  // Otherwise prefer "queued" (the more permissive state).
  if (existing === "queued" || incoming === "queued") return "queued"
  return existing
}
