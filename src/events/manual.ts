// Pure handler logic separated from route wiring for testability.
// Validation policy: empty/whitespace-only content is rejected (validated against
// trimmed content), but the original content string is stored as-is so that
// trailing whitespace, punctuation, or formatting from upstream sources is
// preserved verbatim for the classifier.
import { randomUUID } from "node:crypto"
import type { FastifyInstance } from "fastify"
import type { Event } from "../types.js"
import { config } from "../config.js"
import { pushUnprocessedEvent } from "../state.js"

export type ManualEventInput = { content: unknown; author?: unknown }

export type ManualEventResult =
  | { ok: true; event: Event }
  | { ok: false; error: string }

export function ingestManualEvent(
  input: ManualEventInput,
  now: () => number = Date.now,
): ManualEventResult {
  if (typeof input.content !== "string") {
    return { ok: false, error: "content must be a string" }
  }
  const content = input.content
  if (content.trim() === "") {
    return { ok: false, error: "content cannot be empty" }
  }
  if (content.length > config.MAX_EVENT_CONTENT_LENGTH) {
    return { ok: false, error: "content exceeds max length" }
  }

  let author: string | undefined
  if (input.author !== undefined) {
    if (typeof input.author !== "string") {
      return { ok: false, error: "author must be a string" }
    }
    author = input.author
  }

  const event: Event = {
    id: randomUUID(),
    source: "manual",
    timestamp: now(),
    content, // stored as-is (see file header)
    ...(author !== undefined ? { author } : {}),
  }

  pushUnprocessedEvent(event)
  return { ok: true, event }
}

export async function registerEventRoutes(
  app: FastifyInstance,
): Promise<void> {
  app.post("/events", async (request, reply) => {
    const raw = request.body
    const body: ManualEventInput =
      raw && typeof raw === "object" ? (raw as ManualEventInput) : { content: undefined }
    const result = ingestManualEvent(body)
    if (!result.ok) {
      reply.code(400)
      return { ok: false, error: result.error }
    }
    return { ok: true, event_id: result.event.id }
  })
}
