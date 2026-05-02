/**
 * Classifier: groups raw events into prioritized topics via an LLM.
 *
 * Public surface:
 *   - classifyEvents(events, provider?): Promise<Topic[]>
 *       One-shot classification. Builds a strict JSON-only prompt, retries
 *       once on parse/validation failure, then throws on the second failure.
 *       Network errors propagate.
 *   - startClassifierLoop(): ClassifierLoop
 *       Long-running orchestration. Polls state every 5 seconds and triggers
 *       classification when (count >= 10) OR (>=30s since last run with any
 *       pending events). Re-entrancy is guarded with an in-flight flag.
 *
 * Provider injection: classifyEvents() optionally accepts an LLMProvider so
 * tests can pass a stub. Default is getLLMProvider() (env-driven).
 */

import type { Event, Topic } from "./types.js"
import { config } from "./config.js"
import { state, markEventsProcessed } from "./state.js"
import {
  type LLMMessage,
  type LLMProvider,
  getLLMProvider,
} from "./llm/index.js"

const MAX_BATCH = 50
const TRIGGER_COUNT = 10
const TRIGGER_INTERVAL_MS = 30_000
const TICK_MS = 5_000

const SYSTEM_PROMPT = [
  "You are a classifier for a live AI radio show. You receive raw events",
  "(messages, links, etc.) and group them into broadcast-worthy topics.",
  "",
  "Return ONLY a JSON array. No prose, no markdown, no commentary.",
  "Each element MUST be an object with exactly these fields:",
  '  - topic_id: string (lowercase snake_case, non-empty)',
  '  - title: string (non-empty, short)',
  '  - description: string (1-2 sentences)',
  "  - event_ids: array of strings — MUST be a subset of the input event ids",
  "  - priority_score: number in [0, 1]",
  "",
  "If multiple events are about the same thing, group them into one topic.",
  "Pick a stable topic_id so future calls about the same subject can merge.",
  "Do not invent event ids. Do not include any other fields.",
].join("\n")

function defaultModel(provider: LLMProvider): string {
  if (config.CLASSIFIER_MODEL.length > 0) return config.CLASSIFIER_MODEL
  if (provider.name === "openai") return "gpt-4o-mini"
  if (provider.name === "anthropic") return "claude-3-5-sonnet-latest"
  return "mock"
}

function buildMessages(events: Event[]): LLMMessage[] {
  // We strip metadata to keep the prompt compact and predictable. The
  // classifier only needs id + content + (optional) author/source.
  const compact = events.map((e) => ({
    id: e.id,
    source: e.source,
    timestamp: e.timestamp,
    content: e.content,
    ...(e.author ? { author: e.author } : {}),
  }))

  const userPrompt = [
    "[[CLASSIFY_REQUEST]]",
    "Classify the following events into topics. Return ONLY a JSON array.",
    "",
    "Events:",
    JSON.stringify(compact, null, 2),
  ].join("\n")

  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userPrompt },
  ]
}

/**
 * Parse and validate the LLM's raw response.
 *
 * Tolerated shapes:
 *   - JSON array of topic objects
 *   - JSON object with `topics: [...]`
 *
 * Per-topic rules:
 *   - topic_id: required, non-empty string
 *   - title: required, non-empty string
 *   - description: string (defaults to "" if missing)
 *   - event_ids: filtered to known ids; topic dropped if zero remain
 *   - priority_score: must be a finite number; clamped to [0, 1]
 *     (NaN/Infinity → topic dropped, not thrown)
 *
 * Throws on JSON parse failure or wrong top-level shape so the caller can
 * retry once with a stern follow-up message.
 */
export function parseAndValidate(
  raw: string,
  inputEventIds: Set<string>,
): Topic[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    throw new Error(
      `classifier: response is not valid JSON: ${(err as Error).message}`,
    )
  }

  let arr: unknown[]
  if (Array.isArray(parsed)) {
    arr = parsed
  } else if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { topics?: unknown }).topics)
  ) {
    arr = (parsed as { topics: unknown[] }).topics
  } else {
    throw new Error(
      "classifier: response must be a JSON array or { topics: [...] }",
    )
  }

  const now = Date.now()
  const out: Topic[] = []

  for (const item of arr) {
    if (!item || typeof item !== "object") continue
    const obj = item as Record<string, unknown>

    const topic_id = obj.topic_id
    if (typeof topic_id !== "string" || topic_id.trim() === "") continue

    const title = obj.title
    if (typeof title !== "string" || title.trim() === "") continue

    const description =
      typeof obj.description === "string" ? obj.description : ""

    const rawEventIds = obj.event_ids
    if (!Array.isArray(rawEventIds)) continue
    const event_ids = rawEventIds.filter(
      (x): x is string => typeof x === "string" && inputEventIds.has(x),
    )
    if (event_ids.length === 0) continue // entirely unknown / empty → drop

    const rawScore = obj.priority_score
    if (typeof rawScore !== "number" || !Number.isFinite(rawScore)) continue
    const priority_score = Math.max(0, Math.min(1, rawScore))

    out.push({
      topic_id,
      title,
      description,
      event_ids,
      priority_score,
      created_at: now,
      status: "queued",
    })
  }

  return out
}

export async function classifyEvents(
  events: Event[],
  provider: LLMProvider = getLLMProvider(),
): Promise<Topic[]> {
  if (events.length === 0) return []

  const batch = events.length > MAX_BATCH ? events.slice(0, MAX_BATCH) : events
  const inputIds = new Set(batch.map((e) => e.id))
  const messages = buildMessages(batch)
  const model = defaultModel(provider)

  // First attempt.
  let raw: string
  try {
    raw = await provider.complete(messages, {
      model,
      responseFormat: "json",
      temperature: 0.2,
    })
    return parseAndValidate(raw, inputIds)
  } catch (firstErr) {
    // Retry once with a stern follow-up. We only retry on parse/validation
    // errors; network errors are still surfaced because the throw will be
    // caught by this same try/except and we'll re-call complete().
    // (For v1 simplicity we don't distinguish — both get one retry.)
    const retryMessages: LLMMessage[] = [
      ...messages,
      { role: "assistant", content: typeof raw! === "string" ? raw! : "" },
      {
        role: "user",
        content:
          "Your previous response was not valid JSON or did not match the schema. " +
          "Return ONLY a valid JSON array of topic objects matching the schema. " +
          "No prose. No markdown. No commentary.",
      },
    ]

    const retryRaw = await provider.complete(retryMessages, {
      model,
      responseFormat: "json",
      temperature: 0,
    })
    try {
      return parseAndValidate(retryRaw, inputIds)
    } catch (secondErr) {
      throw new Error(
        `classifier: failed after retry. first=${(firstErr as Error).message} second=${(secondErr as Error).message}`,
      )
    }
  }
}

// ---------- Loop ----------

export type ClassifierLoop = { stop: () => void }

export function startClassifierLoop(
  options: { provider?: LLMProvider; tickMs?: number } = {},
): ClassifierLoop {
  const tickMs = options.tickMs ?? TICK_MS
  const provider = options.provider // resolved per-call below if undefined
  // Start the 30s window at loop creation so a single event sitting in the
  // buffer doesn't trigger immediately on the first tick.
  let lastClassifyAt = Date.now()
  let inFlight = false

  const tick = async (): Promise<void> => {
    if (inFlight) return
    const count = state.unprocessedEvents.length
    if (count === 0) return

    const since = Date.now() - lastClassifyAt
    const shouldRun = count >= TRIGGER_COUNT || since >= TRIGGER_INTERVAL_MS
    if (!shouldRun) return

    inFlight = true
    state.isGenerating = true

    // Snapshot up to MAX_BATCH events so concurrent ingestion doesn't shift
    // the array under us. We don't mutate state until the call succeeds.
    const snapshot = state.unprocessedEvents.slice(0, MAX_BATCH)

    try {
      const topics = await classifyEvents(
        snapshot,
        provider ?? getLLMProvider(),
      )
      for (const t of topics) state.queue.enqueue(t)
      markEventsProcessed(snapshot.map((e) => e.id))
      lastClassifyAt = Date.now()
      state.lastError = null
    } catch (err) {
      // Leave events unprocessed for the next tick.
      state.lastError = `classifier: ${(err as Error).message}`
      // eslint-disable-next-line no-console
      console.warn("[classifier]", state.lastError)
    } finally {
      state.isGenerating = false
      inFlight = false
    }
  }

  const handle = setInterval(() => {
    void tick()
  }, tickMs)

  return {
    stop: () => clearInterval(handle),
  }
}
