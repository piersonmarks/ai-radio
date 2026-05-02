/**
 * Audio assembler (Task 7).
 *
 * Wraps the chosen Synthesizer, writes the stitched bytes to disk, and returns
 * an AudioSegment metadata record. State mutation (state.appendSegment) is the
 * director's responsibility — assembler stays pure with respect to state.
 */

import { promises as fs } from "node:fs"
import { randomUUID } from "node:crypto"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { AudioSegment, Turn } from "../types.js"
import { config } from "../config.js"
import { getSynthesizer, type Synthesizer } from "../tts/index.js"
import { getMuxClient, type MuxClient } from "../mux/index.js"
import { readWavHeader } from "./wav.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, "..", "..")
export const DEFAULT_AUDIO_DIR = resolve(projectRoot, "data", "audio")

export type AssembleOptions = {
  topicId: string
  outDir?: string
  synthesizer?: Synthesizer
  muxClient?: MuxClient
}

/**
 * Map a media-type string to a file extension. Returns "bin" (and warns) for
 * anything we don't recognize so the caller can still write something.
 */
function extForMediaType(mediaType: string): string {
  const m = mediaType.toLowerCase()
  if (m === "audio/wav" || m === "audio/x-wav" || m === "audio/wave") return "wav"
  if (m === "audio/mpeg" || m === "audio/mp3") return "mp3"
  // eslint-disable-next-line no-console
  console.warn(`[assembler] unknown TTS mediaType "${mediaType}"; using .bin`)
  return "bin"
}

/**
 * Best-effort duration estimate. WAV: read sample rate + data size from the
 * header. MP3: fall back to a text-length-based estimate (we don't ship a
 * full MPEG frame parser here — UI uses this only for display).
 */
function estimateDurationMs(
  audio: Uint8Array,
  ext: string,
  turns: Turn[],
): number {
  if (ext === "wav") {
    const header = readWavHeader(audio)
    if (header) {
      const bytesPerSample = (header.bitsPerSample / 8) * header.numChannels
      if (bytesPerSample > 0 && header.sampleRate > 0) {
        const samples = header.dataSize / bytesPerSample
        return Math.round((samples / header.sampleRate) * 1000)
      }
    }
  }
  // Fallback heuristic: roughly 60ms per character of input text, floor 20s.
  const heuristic = turns.reduce((sum, t) => sum + t.text.length * 60, 0)
  return Math.max(20_000, heuristic)
}

async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
}

async function pruneOldFiles(dir: string, cap: number): Promise<void> {
  try {
    const entries = await fs.readdir(dir)
    if (entries.length <= cap) return
    // Stat each file to sort by mtime; keep newest `cap`.
    const stats = await Promise.all(
      entries.map(async (name) => {
        const path = join(dir, name)
        try {
          const s = await fs.stat(path)
          return { path, mtime: s.mtimeMs, isFile: s.isFile() }
        } catch {
          return { path, mtime: 0, isFile: false }
        }
      }),
    )
    const files = stats.filter((s) => s.isFile)
    if (files.length <= cap) return
    files.sort((a, b) => a.mtime - b.mtime)
    const toDelete = files.slice(0, files.length - cap)
    await Promise.all(
      toDelete.map(async ({ path }) => {
        try {
          await fs.unlink(path)
        } catch (err) {
          // eslint-disable-next-line no-console
          console.warn(`[assembler] failed to delete ${path}: ${(err as Error).message}`)
        }
      }),
    )
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[assembler] cleanup failed for dir ${dir}: ${(err as Error).message}`,
    )
  }
}

/**
 * Synthesize the dialogue, write to disk, and return the AudioSegment record.
 *
 * Throws when `turns` is empty. If the synthesizer throws we propagate — the
 * director (Task 8) decides whether to mark the topic failed.
 */
export async function assembleSegment(
  turns: Turn[],
  opts: AssembleOptions,
): Promise<AudioSegment> {
  if (turns.length === 0) {
    throw new Error("assembleSegment: no turns")
  }
  const outDir = opts.outDir ?? DEFAULT_AUDIO_DIR
  const synth = opts.synthesizer ?? getSynthesizer()

  const result = await synth.synthesizeConversation(turns)
  const ext = extForMediaType(result.mediaType)

  const segmentId = randomUUID()
  const filename = `${opts.topicId}-${segmentId}.${ext}`
  const filepath = join(outDir, filename)

  await ensureDir(outDir)
  await fs.writeFile(filepath, result.audio)

  // Best-effort cleanup of older files past the disk cap.
  void pruneOldFiles(outDir, config.MAX_SEGMENTS_DISK)

  const duration_ms = estimateDurationMs(result.audio, ext, turns)

  // Try uploading to Mux when enabled. Failures fall back to local URL so
  // the demo never depends on a third-party being healthy.
  const localUrl = `/audio/${segmentId}`
  let audio_url = localUrl
  const mux = opts.muxClient ?? getMuxClient()
  if (mux.enabled) {
    try {
      const muxResult = await mux.uploadAudio({
        bytes: result.audio,
        mediaType: result.mediaType,
      })
      audio_url = muxResult.playbackUrl
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn(
        `[assembler] Mux upload failed for segment ${segmentId}; falling back to local: ${(err as Error)?.message ?? String(err)}`,
      )
      audio_url = localUrl
    }
  }

  return {
    id: segmentId,
    topic_id: opts.topicId,
    audio_url,
    duration_ms,
    created_at: Date.now(),
    status: "ready",
  }
}
