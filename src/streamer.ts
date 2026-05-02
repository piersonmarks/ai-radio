/**
 * Stream routes (Task 7).
 *
 * - GET /audio/:segmentId — serves a previously assembled segment file.
 *   Files on disk are named `<topicId>-<segmentId>.<ext>`, so we scan the
 *   directory for any file whose name contains `-<segmentId>.`.
 * - GET /stream — compatibility endpoint. Serves the latest "ready" segment
 *   from state.segments, or 204 No Content if none.
 *
 * The director (Task 8) is responsible for pushing AudioSegment records into
 * state.segments via state.appendSegment. This file does not write state.
 */

import { promises as fs } from "node:fs"
import { extname, join } from "node:path"
import type { FastifyInstance } from "fastify"
import { state } from "./state.js"
import { DEFAULT_AUDIO_DIR } from "./audio/assembler.js"

export type StreamRouteOptions = {
  audioDir?: string
}

const MEDIA_TYPES: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
}

function mediaTypeForExt(ext: string): string {
  return MEDIA_TYPES[ext.toLowerCase()] ?? "application/octet-stream"
}

/**
 * Find the on-disk file for a segment id by scanning `audioDir`. Files are
 * named `<topicId>-<segmentId>.<ext>` so we match `-<segmentId>.` to anchor
 * the segment id at the right boundary. Returns null when not found.
 */
export async function findSegmentFile(
  audioDir: string,
  segmentId: string,
): Promise<{ path: string; mediaType: string } | null> {
  let entries: string[]
  try {
    entries = await fs.readdir(audioDir)
  } catch {
    return null
  }
  const needle = `-${segmentId}.`
  for (const entry of entries) {
    if (entry.includes(needle)) {
      const path = join(audioDir, entry)
      try {
        const stat = await fs.stat(path)
        if (!stat.isFile()) continue
      } catch {
        continue
      }
      return { path, mediaType: mediaTypeForExt(extname(entry)) }
    }
  }
  return null
}

export async function registerStreamRoutes(
  app: FastifyInstance,
  opts: StreamRouteOptions = {},
): Promise<void> {
  const audioDir = opts.audioDir ?? DEFAULT_AUDIO_DIR

  app.get<{ Params: { segmentId: string } }>(
    "/audio/:segmentId",
    async (request, reply) => {
      const { segmentId } = request.params
      const found = await findSegmentFile(audioDir, segmentId)
      if (!found) {
        reply.code(404)
        return { ok: false, error: "segment not found" }
      }
      const data = await fs.readFile(found.path)
      reply.type(found.mediaType)
      return reply.send(data)
    },
  )

  app.get("/stream", async (_request, reply) => {
    const latest = [...state.segments].reverse().find((s) => s.status === "ready")
    if (!latest) {
      reply.code(204)
      return reply.send()
    }
    const found = await findSegmentFile(audioDir, latest.id)
    if (!found) {
      reply.code(204)
      return reply.send()
    }
    const data = await fs.readFile(found.path)
    reply.type(found.mediaType)
    return reply.send(data)
  })
}
