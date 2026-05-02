/**
 * LLM provider abstraction. Tasks 4 (classifier), 5 (dialogue), and 6 (summary)
 * all share this interface so we can swap providers (or the mock) per-call
 * without changing call sites.
 *
 * Selection rules (see getLLMProvider):
 *   - LLM_PROVIDER=openai with non-empty OPENAI_API_KEY → openai
 *   - LLM_PROVIDER=anthropic with non-empty ANTHROPIC_API_KEY → anthropic
 *   - otherwise mock (with a one-line warning if a real provider was requested
 *     but its key was missing)
 *
 * The mock provider's behavior is part of the public contract: it pattern-
 * matches on marker strings ([[CLASSIFY_REQUEST]], [[DIALOGUE_REQUEST]],
 * [[SUMMARY_REQUEST]]) so downstream tasks can produce deterministic stubs
 * in dev mode. Don't break those markers without updating callers.
 */

import { config } from "../config.js"

export type LLMMessage = {
  role: "system" | "user" | "assistant"
  content: string
}

export type LLMOptions = {
  model: string
  temperature?: number
  // Best-effort hint. Honored by mock and openai (response_format json_object).
  // Anthropic ignores this — we still ask for JSON via the system prompt.
  responseFormat?: "json" | "text"
  maxTokens?: number
}

export type LLMProvider = {
  name: "openai" | "anthropic" | "mock"
  complete(messages: LLMMessage[], opts: LLMOptions): Promise<string>
}

// ---------- Mock provider ----------

function extractEventIdsFromPrompt(prompt: string): string[] {
  // Heuristic: pull out anything that looks like "id":"..." or id: "..." from
  // the prompt body. The classifier serializes events as JSON with `id` keys,
  // so this matches the contract used in src/classifier.ts.
  const ids = new Set<string>()
  const re = /["']id["']\s*:\s*["']([^"']+)["']/g
  let m: RegExpExecArray | null
  while ((m = re.exec(prompt)) !== null) {
    ids.add(m[1]!)
  }
  return Array.from(ids)
}

function extractTopicTitle(prompt: string): string {
  // Prefer "title": "..." matches (used by dialogue/summary prompts).
  const m = /["']title["']\s*:\s*["']([^"']+)["']/.exec(prompt)
  if (m) return m[1]!
  return "this topic"
}

const mockProvider: LLMProvider = {
  name: "mock",
  async complete(messages: LLMMessage[], _opts: LLMOptions): Promise<string> {
    const userPrompt = messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n")

    if (userPrompt.includes("[[CLASSIFY_REQUEST]]")) {
      const eventIds = extractEventIdsFromPrompt(userPrompt)
      const payload = [
        {
          topic_id: "mock_topic_1",
          title: "Mock Topic",
          description: "Auto-generated mock topic for dev mode.",
          event_ids: eventIds,
          priority_score: 0.6,
        },
      ]
      return JSON.stringify(payload)
    }

    if (userPrompt.includes("[[DIALOGUE_REQUEST]]")) {
      const title = extractTopicTitle(userPrompt)
      return [
        `HOST_A: Welcome, this is a mock conversation about ${title}.`,
        `HOST_B: Yes, in the mock provider we keep things short.`,
        `HOST_A: Right, that's the demo flow.`,
        `HOST_B: Back to you, listeners.`,
      ].join("\n")
    }

    if (userPrompt.includes("[[SUMMARY_REQUEST]]")) {
      const title = extractTopicTitle(userPrompt)
      return `In mock mode, hosts briefly covered ${title}.`
    }

    return "mock response"
  },
}

// ---------- OpenAI provider ----------

const OPENAI_DEFAULT_MODEL = "gpt-4o-mini"
const OPENAI_URL = "https://api.openai.com/v1/chat/completions"

function makeOpenAIProvider(apiKey: string): LLMProvider {
  return {
    name: "openai",
    async complete(messages, opts) {
      const body: Record<string, unknown> = {
        model: opts.model || OPENAI_DEFAULT_MODEL,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
      }
      if (typeof opts.temperature === "number") body.temperature = opts.temperature
      if (typeof opts.maxTokens === "number") body.max_tokens = opts.maxTokens
      if (opts.responseFormat === "json") {
        body.response_format = { type: "json_object" }
      }

      const res = await fetch(OPENAI_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      })

      if (!res.ok) {
        const text = await safeReadText(res)
        throw new Error(`OpenAI error ${res.status}: ${text}`)
      }

      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[]
      }
      const content = json.choices?.[0]?.message?.content
      if (typeof content !== "string") {
        throw new Error("OpenAI response missing choices[0].message.content")
      }
      return content
    },
  }
}

// ---------- Anthropic provider ----------

const ANTHROPIC_DEFAULT_MODEL = "claude-3-5-sonnet-latest"
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
const ANTHROPIC_VERSION = "2023-06-01"
const ANTHROPIC_DEFAULT_MAX_TOKENS = 1024

function makeAnthropicProvider(apiKey: string): LLMProvider {
  return {
    name: "anthropic",
    async complete(messages, opts) {
      // Anthropic Messages API: top-level `system` string + only user/assistant
      // turns in `messages`. Concatenate any system messages we were given.
      const systemParts: string[] = []
      const turns: { role: "user" | "assistant"; content: string }[] = []
      for (const m of messages) {
        if (m.role === "system") {
          systemParts.push(m.content)
        } else {
          turns.push({ role: m.role, content: m.content })
        }
      }

      const body: Record<string, unknown> = {
        model: opts.model || ANTHROPIC_DEFAULT_MODEL,
        max_tokens: opts.maxTokens ?? ANTHROPIC_DEFAULT_MAX_TOKENS,
        messages: turns,
      }
      if (systemParts.length > 0) body.system = systemParts.join("\n\n")
      if (typeof opts.temperature === "number") body.temperature = opts.temperature

      const res = await fetch(ANTHROPIC_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
        },
        body: JSON.stringify(body),
      })

      if (!res.ok) {
        const text = await safeReadText(res)
        throw new Error(`Anthropic error ${res.status}: ${text}`)
      }

      const json = (await res.json()) as {
        content?: { type: string; text?: string }[]
      }
      const parts = json.content ?? []
      const text = parts
        .filter((p) => p.type === "text" && typeof p.text === "string")
        .map((p) => p.text as string)
        .join("")
      if (text.length === 0) {
        throw new Error("Anthropic response had no text content")
      }
      return text
    },
  }
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text()
  } catch {
    return "<unreadable body>"
  }
}

// ---------- Selector ----------

let warnedForMissingKey = false

export function getLLMProvider(): LLMProvider {
  if (config.LLM_PROVIDER === "openai") {
    if (config.OPENAI_API_KEY.length > 0) {
      return makeOpenAIProvider(config.OPENAI_API_KEY)
    }
    if (!warnedForMissingKey) {
      // eslint-disable-next-line no-console
      console.warn(
        "[llm] LLM_PROVIDER=openai but OPENAI_API_KEY is empty; falling back to mock provider.",
      )
      warnedForMissingKey = true
    }
    return mockProvider
  }

  if (config.LLM_PROVIDER === "anthropic") {
    if (config.ANTHROPIC_API_KEY.length > 0) {
      return makeAnthropicProvider(config.ANTHROPIC_API_KEY)
    }
    if (!warnedForMissingKey) {
      // eslint-disable-next-line no-console
      console.warn(
        "[llm] LLM_PROVIDER=anthropic but ANTHROPIC_API_KEY is empty; falling back to mock provider.",
      )
      warnedForMissingKey = true
    }
    return mockProvider
  }

  return mockProvider
}

// Exported for tests that want direct access to the mock without going through
// env-based selection.
export const __mockProviderForTests = mockProvider
export const __makeOpenAIProviderForTests = makeOpenAIProvider
export const __makeAnthropicProviderForTests = makeAnthropicProvider

// Reset the warn-once flag between tests.
export function __resetLLMWarnFlagForTests(): void {
  warnedForMissingKey = false
}
