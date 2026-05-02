/**
 * Dialogue generator: turns a queued Topic into a list of speaker-labeled Turns.
 *
 * Strategy (per docs/plan.md, Task 5):
 *   - ONE LLM call writes both hosts at once. Cheaper and avoids gaps that
 *     come from independent per-host prompts.
 *   - Output format: lines of `HOST_A: ...` / `HOST_B: ...`. We parse those
 *     into Turn[]. Consecutive same-speaker lines coalesce into a single turn
 *     so a multi-paragraph reply still maps to one Turn.
 *   - Validation: both hosts present and >= 4 turns total. One retry with a
 *     stern follow-up, then a deterministic 2-turn fallback.
 *
 * Provider injection mirrors the classifier: tests pass a stub LLMProvider;
 * production passes nothing and we resolve via getLLMProvider().
 */

import type { Topic, Turn, ShowSummary } from "./types.js"
import { config } from "./config.js"
import {
  type LLMMessage,
  type LLMProvider,
  getLLMProvider,
} from "./llm/index.js"

const SYSTEM_PROMPT = [
  "You are writing a radio show dialogue between two hosts.",
  "Maya (HOST_A) is curious, warm, and loves to ask questions.",
  "Theo (HOST_B) is dry, witty, and pulls in trivia.",
  "Keep them collaborative and not adversarial.",
  "Format every line as `HOST_A: <text>` or `HOST_B: <text>` on its own line.",
  "Generate 8–14 short turns that read naturally.",
  "No stage directions, no narration outside the labels.",
  "Aim for 60–90 seconds when read aloud (i.e., roughly 150–230 words total).",
].join(" ")

function defaultModel(provider: LLMProvider): string {
  if (config.DIALOGUE_MODEL.length > 0) return config.DIALOGUE_MODEL
  if (provider.name === "openai") return "gpt-4o-mini"
  if (provider.name === "anthropic") return "claude-3-5-sonnet-latest"
  return "mock"
}

function buildMessages(topic: Topic, showSummary: ShowSummary): LLMMessage[] {
  // Recent context: just the last 5 covered topic briefs. Keeps prompt small.
  const recent = showSummary.topics_covered.slice(-5)
  const recentBlock =
    recent.length > 0
      ? recent.map((t) => `- ${t.brief}`).join("\n")
      : "(none yet)"

  const jokes = showSummary.running_jokes
  const jokesBlock =
    jokes.length > 0 ? jokes.map((j) => `- ${j}`).join("\n") : "(none)"

  const userPrompt = [
    "[[DIALOGUE_REQUEST]]",
    "Write the next radio segment as a labeled dialogue.",
    "",
    "Topic:",
    JSON.stringify(
      { title: topic.title, description: topic.description },
      null,
      2,
    ),
    "",
    "Recent topics already covered this show:",
    recentBlock,
    "",
    "Running jokes / callbacks:",
    jokesBlock,
    "",
    "Return only the labeled lines — no preamble, no closing remarks outside the labels.",
  ].join("\n")

  return [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userPrompt },
  ]
}

/**
 * Parse a raw LLM response into Turn[]. Tolerant of:
 *   - Mixed-case labels (`Host_A:`, `host_b:` → HOST_A/HOST_B)
 *   - Extra whitespace, blank lines
 *   - Non-label noise lines (skipped)
 *   - Multi-line same-speaker runs (coalesced into one turn, joined with " ")
 *
 * Returns [] when no labeled lines are present.
 */
export function parseDialogue(text: string): Turn[] {
  if (typeof text !== "string" || text.length === 0) return []

  const labelRe = /^(HOST_[AB])\s*:\s*(.+)$/i
  const turns: Turn[] = []

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const m = labelRe.exec(line)
    if (!m) continue

    const speaker = m[1]!.toUpperCase() as Turn["speaker"]
    const body = m[2]!.trim()
    if (body.length === 0) continue

    const last = turns[turns.length - 1]
    if (last && last.speaker === speaker) {
      // Coalesce multi-line same-speaker runs into one turn.
      last.text = `${last.text} ${body}`
    } else {
      turns.push({ speaker, text: body })
    }
  }

  return turns
}

function isValid(turns: Turn[]): boolean {
  if (turns.length < 4) return false
  let hasA = false
  let hasB = false
  for (const t of turns) {
    if (t.speaker === "HOST_A") hasA = true
    else if (t.speaker === "HOST_B") hasB = true
    if (hasA && hasB) return true
  }
  return hasA && hasB
}

function fallbackTurns(topic: Topic): Turn[] {
  return [
    {
      speaker: "HOST_A",
      text: `Welcome back. Today we're going to talk about ${topic.title}.`,
    },
    {
      speaker: "HOST_B",
      text: `Sounds good — let's keep this one short and move on.`,
    },
  ]
}

const RETRY_USER_MESSAGE =
  "Your previous response did not include enough dialogue from both HOST_A and HOST_B. " +
  "Return only labeled lines like 'HOST_A: ...' and 'HOST_B: ...' with at least 4 total turns " +
  "and at least one from each host."

/**
 * Generate dialogue for a topic. Always returns a non-empty Turn[]: on
 * unrecoverable failure (parse, validation, or thrown errors after one retry)
 * a deterministic 2-turn fallback is returned and a single warning is logged.
 *
 * Does NOT touch state.lastError — that's the director's job (Task 8).
 */
export async function generateDialogue(
  topic: Topic,
  showSummary: ShowSummary,
  provider: LLMProvider = getLLMProvider(),
): Promise<Turn[]> {
  const messages = buildMessages(topic, showSummary)
  const model = defaultModel(provider)

  let firstRaw: string | undefined
  let firstError: Error | undefined

  // ---- Attempt 1 ----
  try {
    firstRaw = await provider.complete(messages, {
      model,
      responseFormat: "text",
      temperature: 0.8,
      maxTokens: 700,
    })
    const parsed = parseDialogue(firstRaw)
    if (isValid(parsed)) return parsed
  } catch (err) {
    firstError = err as Error
  }

  // ---- Attempt 2 ----
  // The retry conversation includes the prior assistant response (if any) so
  // the model can self-correct against its own output.
  const retryMessages: LLMMessage[] = [
    ...messages,
    { role: "assistant", content: firstRaw ?? "" },
    { role: "user", content: RETRY_USER_MESSAGE },
  ]

  try {
    const retryRaw = await provider.complete(retryMessages, {
      model,
      responseFormat: "text",
      temperature: 0.6,
      maxTokens: 700,
    })
    const parsed = parseDialogue(retryRaw)
    if (isValid(parsed)) return parsed
    // eslint-disable-next-line no-console
    console.warn(
      `[dialogue] both attempts failed validation for topic "${topic.title}"; using fallback`,
    )
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[dialogue] both attempts threw for topic "${topic.title}" (first=${firstError?.message ?? "ok"} second=${(err as Error).message}); using fallback`,
    )
  }

  return fallbackTurns(topic)
}
