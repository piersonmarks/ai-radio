/**
 * Summary updater: produces a one-sentence brief of a covered topic and folds
 * it into the running ShowSummary.
 *
 * Public surface:
 *   - updateSummary(showSummary, topic, turns, provider?): Promise<ShowSummary>
 *       Returns a NEW ShowSummary (immutable update). Tries the LLM for a
 *       concise sentence; falls back to a deterministic brief on any error
 *       or empty response. Caps `topics_covered` to the most recent 5.
 *       If `topic_id` already appears in `topics_covered`, that entry's
 *       `brief` is replaced in-place rather than duplicated.
 *   - deterministicBrief(topic): string
 *   - trimToWordBoundary(text, max): string
 *
 * `show_tone` and `running_jokes` are NOT modified by this function.
 *
 * Provider injection: tests can pass a stub LLMProvider. Default is
 * getLLMProvider() (env-driven).
 */

import type { Topic, Turn, ShowSummary } from "./types.js"
import {
  type LLMMessage,
  type LLMProvider,
  getLLMProvider,
} from "./llm/index.js"
import { config } from "./config.js"

const MAX_TOPICS_COVERED = 5
const MAX_BRIEF_LENGTH = 200
const TURNS_PREVIEW_COUNT = 6

const SYSTEM_PROMPT =
  "You write radio show recap sentences. Given a topic and a brief transcript, " +
  "produce ONE concise sentence (max 200 characters) summarizing what was discussed. " +
  "No quotes, no host names, no preamble. Plain text only."

function defaultModel(provider: LLMProvider): string {
  if (config.SUMMARY_MODEL.length > 0) return config.SUMMARY_MODEL
  if (provider.name === "openai") return "gpt-4o-mini"
  if (provider.name === "anthropic") return "claude-3-5-sonnet-latest"
  return "mock"
}

/**
 * If `text` fits in `max`, return as-is. Otherwise, trim at the last whitespace
 * at-or-before index `max - 1` and append "…". If no whitespace exists in that
 * window, hard-truncate to `max - 1` chars and append "…".
 *
 * Note: returned string length is at most `max` (counting the ellipsis as 1).
 * Example: trimToWordBoundary("hello world foo", 10) → "hello…" (the last
 * whitespace at-or-before index 9 is at index 5; we keep "hello" + "…").
 */
export function trimToWordBoundary(text: string, max: number): string {
  if (max <= 0) return ""
  if (text.length <= max) return text

  // Reserve one char for the ellipsis.
  const window = text.slice(0, max - 1)
  // Find the index of the last whitespace character in `window`.
  let lastSpace = -1
  for (let i = window.length - 1; i >= 0; i--) {
    if (/\s/.test(window[i]!)) {
      lastSpace = i
      break
    }
  }

  let cut: number
  if (lastSpace >= 0) {
    cut = lastSpace
  } else {
    // No whitespace in window; hard-truncate.
    cut = max - 1
  }
  // Trim trailing whitespace before appending ellipsis for clean output.
  const head = text.slice(0, cut).replace(/\s+$/, "")
  if (head.length === 0) {
    // Pathological: leading whitespace only. Hard-truncate.
    return text.slice(0, max - 1) + "…"
  }
  return head + "…"
}

/**
 * Build a deterministic one-sentence brief from a topic. Format is
 * `${title}: ${description}`, truncated at a word boundary to ≤ 200 chars.
 * If the title plus ": " already exceeds 200 chars, fall back to a
 * title-only ellipsis variant.
 */
export function deterministicBrief(topic: Topic): string {
  const title = topic.title.trim()
  const description = topic.description.trim()

  if (description.length === 0) {
    return trimToWordBoundary(title, MAX_BRIEF_LENGTH)
  }

  // If even "title: " doesn't fit comfortably, fall back to title-only.
  if (title.length + 2 >= MAX_BRIEF_LENGTH) {
    return trimToWordBoundary(title, MAX_BRIEF_LENGTH)
  }

  const combined = `${title}: ${description}`
  return trimToWordBoundary(combined, MAX_BRIEF_LENGTH)
}

function buildMessages(topic: Topic, turns: Turn[]): LLMMessage[] {
  const previewTurns = turns.slice(0, TURNS_PREVIEW_COUNT).map((t) => ({
    speaker: t.speaker,
    text: t.text,
  }))

  const userPrompt = [
    "[[SUMMARY_REQUEST]]",
    "Summarize what was discussed for this topic in ONE sentence (max 200 chars).",
    "",
    "Topic:",
    JSON.stringify(
      {
        topic_id: topic.topic_id,
        title: topic.title,
        description: topic.description,
      },
      null,
      2,
    ),
    "",
    "Transcript preview:",
    JSON.stringify(previewTurns, null, 2),
  ].join("\n")

  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userPrompt },
  ]
}

/**
 * Pull the first non-empty trimmed line from a model response. If the chosen
 * line exceeds MAX_BRIEF_LENGTH, trim it at a word boundary.
 * Returns "" if no non-empty line is found.
 */
function firstUsefulLine(raw: string): string {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      return trimmed.length > MAX_BRIEF_LENGTH
        ? trimToWordBoundary(trimmed, MAX_BRIEF_LENGTH)
        : trimmed
    }
  }
  return ""
}

export async function updateSummary(
  showSummary: ShowSummary,
  topic: Topic,
  turns: Turn[],
  provider: LLMProvider = getLLMProvider(),
): Promise<ShowSummary> {
  let brief = ""
  try {
    const raw = await provider.complete(buildMessages(topic, turns), {
      model: defaultModel(provider),
      responseFormat: "text",
      temperature: 0.4,
      maxTokens: 120,
    })
    brief = firstUsefulLine(raw)
  } catch {
    brief = ""
  }

  if (brief.length === 0) {
    brief = deterministicBrief(topic)
  }

  // Build new topics_covered: replace existing entry for this topic_id, else
  // append. Then cap to last MAX_TOPICS_COVERED.
  const existingIndex = showSummary.topics_covered.findIndex(
    (t) => t.topic_id === topic.topic_id,
  )

  let nextCovered: { topic_id: string; brief: string }[]
  if (existingIndex >= 0) {
    nextCovered = showSummary.topics_covered.slice()
    nextCovered[existingIndex] = { topic_id: topic.topic_id, brief }
  } else {
    nextCovered = [
      ...showSummary.topics_covered,
      { topic_id: topic.topic_id, brief },
    ]
  }
  if (nextCovered.length > MAX_TOPICS_COVERED) {
    nextCovered = nextCovered.slice(-MAX_TOPICS_COVERED)
  }

  return {
    topics_covered: nextCovered,
    show_tone: showSummary.show_tone,
    running_jokes: showSummary.running_jokes.slice(),
  }
}
