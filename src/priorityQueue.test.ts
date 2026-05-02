import { describe, expect, it } from "vitest"
import { PriorityQueue } from "./priorityQueue.js"
import type { Topic } from "./types.js"

function topic(overrides: Partial<Topic> = {}): Topic {
  return {
    topic_id: overrides.topic_id ?? "t1",
    title: overrides.title ?? "Title",
    description: overrides.description ?? "Description",
    event_ids: overrides.event_ids ?? ["e1"],
    priority_score: overrides.priority_score ?? 0.5,
    created_at: overrides.created_at ?? 1000,
    status: overrides.status ?? "queued",
  }
}

describe("PriorityQueue.enqueue", () => {
  it("adds a topic and increments size", () => {
    const q = new PriorityQueue()
    expect(q.size()).toBe(0)
    q.enqueue(topic({ topic_id: "a" }))
    expect(q.size()).toBe(1)
  })

  it("returns highest priority first via peek/toArray with mixed priorities", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "low", priority_score: 0.1 }))
    q.enqueue(topic({ topic_id: "high", priority_score: 0.9 }))
    q.enqueue(topic({ topic_id: "mid", priority_score: 0.5 }))

    expect(q.peek()[0]?.topic_id).toBe("high")
    expect(q.toArray().map((t) => t.topic_id)).toEqual(["high", "mid", "low"])
  })

  it("breaks priority ties by older created_at first", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "younger", priority_score: 0.5, created_at: 2000 }))
    q.enqueue(topic({ topic_id: "older", priority_score: 0.5, created_at: 1000 }))
    expect(q.toArray().map((t) => t.topic_id)).toEqual(["older", "younger"])
  })
})

describe("PriorityQueue merge by topic_id", () => {
  it("unions event_ids, dedups, bumps priority by 0.1, keeps existing position (no duplicate entry), size unchanged", () => {
    const q = new PriorityQueue()
    q.enqueue(
      topic({
        topic_id: "shared",
        event_ids: ["e1", "e2"],
        priority_score: 0.4,
        created_at: 1000,
      }),
    )
    expect(q.size()).toBe(1)

    q.enqueue(
      topic({
        topic_id: "shared",
        event_ids: ["e2", "e3"],
        priority_score: 0.6,
        created_at: 2000,
      }),
    )
    expect(q.size()).toBe(1)
    const merged = q.peek()[0]!
    expect(merged.event_ids).toEqual(["e1", "e2", "e3"])
    // max(0.4, 0.6) + 0.1 = 0.7
    expect(merged.priority_score).toBeCloseTo(0.7, 9)
    // older created_at preserved
    expect(merged.created_at).toBe(1000)
  })

  it("clamps merged priority_score to 1.0 (e.g., 0.95 + 0.99 → 1.0, not 1.09)", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "shared", priority_score: 0.99 }))
    q.enqueue(topic({ topic_id: "shared", priority_score: 0.95 }))
    expect(q.size()).toBe(1)
    expect(q.peek()[0]!.priority_score).toBe(1)
  })

  it("does not overwrite title/description on merge", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "shared", title: "Original", description: "Orig desc" }))
    q.enqueue(topic({ topic_id: "shared", title: "New", description: "New desc" }))
    const merged = q.peek()[0]!
    expect(merged.title).toBe("Original")
    expect(merged.description).toBe("Orig desc")
  })

  it("keeps existing terminal/active status (playing/done/failed) on merge", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "shared", status: "playing", priority_score: 0.5 }))
    q.enqueue(topic({ topic_id: "shared", status: "queued", priority_score: 0.5 }))
    expect(q.peek()[0]!.status).toBe("playing")
  })
})

describe("PriorityQueue.dequeue", () => {
  it("returns and removes the top topic", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "low", priority_score: 0.2 }))
    q.enqueue(topic({ topic_id: "high", priority_score: 0.8 }))
    const out = q.dequeue()
    expect(out?.topic_id).toBe("high")
    expect(q.size()).toBe(1)
    expect(q.peek()[0]?.topic_id).toBe("low")
  })

  it("returns undefined on empty queue", () => {
    const q = new PriorityQueue()
    expect(q.dequeue()).toBeUndefined()
  })
})

describe("PriorityQueue.peek", () => {
  it("returns top n without mutating size", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "a", priority_score: 0.1 }))
    q.enqueue(topic({ topic_id: "b", priority_score: 0.5 }))
    q.enqueue(topic({ topic_id: "c", priority_score: 0.9 }))
    q.enqueue(topic({ topic_id: "d", priority_score: 0.3 }))

    const top3 = q.peek(3)
    expect(top3.map((t) => t.topic_id)).toEqual(["c", "b", "d"])
    expect(q.size()).toBe(4)
  })

  it("defaults to 1", () => {
    const q = new PriorityQueue()
    q.enqueue(topic({ topic_id: "a", priority_score: 0.1 }))
    q.enqueue(topic({ topic_id: "b", priority_score: 0.5 }))
    expect(q.peek().length).toBe(1)
    expect(q.peek()[0]!.topic_id).toBe("b")
  })
})

describe("PriorityQueue.decay", () => {
  it("after exactly 1 minute, 0.5 → 0.45 (within 1e-9)", () => {
    const start = 1_000_000_000_000
    const q = new PriorityQueue({ now: start })
    q.enqueue(topic({ topic_id: "t", priority_score: 0.5 }))
    q.decay(start + 60_000)
    expect(q.peek()[0]!.priority_score).toBeCloseTo(0.45, 9)
  })

  it("after exactly 10 minutes, 0.5 → 0.5 * 0.9^10 ≈ 0.1743392... (within 1e-9)", () => {
    const start = 1_000_000_000_000
    const q = new PriorityQueue({ now: start })
    q.enqueue(topic({ topic_id: "t", priority_score: 0.5 }))
    q.decay(start + 60_000 * 10)
    const expected = 0.5 * Math.pow(0.9, 10)
    expect(q.peek()[0]!.priority_score).toBeCloseTo(expected, 9)
  })

  it("drops topics whose score falls below 0.05", () => {
    const start = 1_000_000_000_000
    const q = new PriorityQueue({ now: start })
    q.enqueue(topic({ topic_id: "doomed", priority_score: 0.06 }))
    // 0.06 * 0.9^60 minutes is far below 0.05
    q.decay(start + 60_000 * 60)
    expect(q.size()).toBe(0)
  })

  it("does NOT drop a 'playing' topic even when score falls below 0.05", () => {
    const start = 1_000_000_000_000
    const q = new PriorityQueue({ now: start })
    q.enqueue(
      topic({ topic_id: "live", priority_score: 0.06, status: "playing" }),
    )
    q.decay(start + 60_000 * 60)
    expect(q.size()).toBe(1)
    expect(q.peek()[0]!.status).toBe("playing")
    expect(q.peek()[0]!.priority_score).toBeLessThan(0.05)
  })

  it("non-positive elapsed time is a no-op (does not mutate scores)", () => {
    const start = 1_000_000_000_000
    const q = new PriorityQueue({ now: start })
    q.enqueue(topic({ topic_id: "t", priority_score: 0.5 }))
    q.decay(start) // 0 elapsed
    q.decay(start - 5000) // negative elapsed
    expect(q.peek()[0]!.priority_score).toBe(0.5)
  })
})

describe("PriorityQueue maxSize cap", () => {
  it("evicts the lowest-priority topic when full, keeping the new entry if higher", () => {
    const q = new PriorityQueue({ maxSize: 3 })
    q.enqueue(topic({ topic_id: "a", priority_score: 0.1 }))
    q.enqueue(topic({ topic_id: "b", priority_score: 0.5 }))
    q.enqueue(topic({ topic_id: "c", priority_score: 0.9 }))
    expect(q.size()).toBe(3)

    q.enqueue(topic({ topic_id: "d", priority_score: 0.4 }))
    expect(q.size()).toBe(3)
    const ids = q.toArray().map((t) => t.topic_id)
    expect(ids).toContain("c")
    expect(ids).toContain("b")
    expect(ids).toContain("d")
    expect(ids).not.toContain("a") // lowest got evicted
  })

  it("evicts the lowest-priority topic, which may be the new entry itself", () => {
    const q = new PriorityQueue({ maxSize: 2 })
    q.enqueue(topic({ topic_id: "a", priority_score: 0.5 }))
    q.enqueue(topic({ topic_id: "b", priority_score: 0.6 }))
    q.enqueue(topic({ topic_id: "c", priority_score: 0.1 }))
    expect(q.size()).toBe(2)
    const ids = q.toArray().map((t) => t.topic_id)
    expect(ids).toEqual(["b", "a"])
  })
})
