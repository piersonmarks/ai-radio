/**
 * Mux audio delivery (Task 11).
 *
 * Provides a small wrapper around @mux/mux-node's direct upload flow:
 *   1. Create a direct upload (returns a signed PUT URL).
 *   2. PUT the audio bytes to that URL with the right Content-Type.
 *   3. Poll the upload until Mux has accepted the file (asset_id present).
 *   4. Poll the asset until it transitions to status === "ready".
 *   5. Construct the HLS playback URL: https://stream.mux.com/<id>.m3u8
 *
 * When MUX_TOKEN_ID / MUX_TOKEN_SECRET are not set, getMuxClient() returns
 * a client with `enabled: false`. Callers MUST check `enabled` before calling
 * `uploadAudio` — calling it on a disabled client throws.
 */

import type { ReadStream } from "node:fs"
import Mux from "@mux/mux-node"
import { config } from "../config.js"

export type MuxUploadResult = {
  assetId: string
  playbackId: string
  /** HLS URL: https://stream.mux.com/<playbackId>.m3u8 */
  playbackUrl: string
}

export type MuxUploadOptions = {
  bytes: Uint8Array | Buffer | ReadStream
  /** e.g. "audio/wav" | "audio/mpeg" */
  mediaType: string
  abortSignal?: AbortSignal
}

export type MuxClient = {
  enabled: boolean
  uploadAudio(opts: MuxUploadOptions): Promise<MuxUploadResult>
}

// Minimal structural type of the SDK shape we touch. Lets the unit tests inject
// a fake client without dragging in the full SDK type.
export type MuxSdk = {
  video: {
    uploads: {
      create(body: {
        cors_origin: string
        new_asset_settings?: Record<string, unknown>
      }): Promise<{ id: string; url?: string; asset_id?: string }>
      retrieve(uploadId: string): Promise<{
        id: string
        asset_id?: string
        status?: string
      }>
    }
    assets: {
      retrieve(assetId: string): Promise<{
        id: string
        status?: string
        playback_ids?: Array<{ id: string; policy?: string }>
      }>
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"))
      return
    }
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      reject(new Error("aborted"))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

async function putBytes(
  url: string,
  bytes: Uint8Array | Buffer | ReadStream,
  mediaType: string,
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<void> {
  // Note: Node's built-in fetch handles Uint8Array/Buffer/streams as body.
  // We cast through `unknown` so the types compile under lib ES2022 (which
  // doesn't include the DOM BodyInit type), while the runtime accepts these.
  //
  // We compose the caller's optional AbortSignal with an internal timeout
  // controller so a stalled signed-upload endpoint can't hang the segment
  // pipeline forever. The timeout reuses MUX_POLL_TIMEOUT_MS — its semantics
  // are "max time we'll wait for any single Mux operation".
  const ctrl = new AbortController()
  const timer = setTimeout(() => {
    ctrl.abort(new Error(`Mux PUT timed out after ${timeoutMs}ms`))
  }, timeoutMs)
  const onCallerAbort = () => {
    ctrl.abort(callerSignal?.reason ?? new Error("aborted"))
  }
  if (callerSignal) {
    if (callerSignal.aborted) onCallerAbort()
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true })
  }
  try {
    const res = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": mediaType },
      body: bytes as unknown as ArrayBuffer,
      signal: ctrl.signal,
    })
    if (!res.ok) {
      const text = await res.text().catch(() => "")
      throw new Error(
        `Mux PUT failed: status=${res.status} ${res.statusText}${text ? ` body=${text.slice(0, 200)}` : ""}`,
      )
    }
  } catch (err) {
    // Surface a clear timeout error rather than the bare AbortError.
    if (
      ctrl.signal.aborted &&
      ctrl.signal.reason instanceof Error &&
      /timed out/i.test(ctrl.signal.reason.message)
    ) {
      throw ctrl.signal.reason
    }
    throw err
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener("abort", onCallerAbort)
  }
}

/**
 * Polls until predicate(value) returns truthy, or timeout elapses, or signal aborts.
 * `fetcher` is invoked at each interval; on resolve we test the predicate.
 */
async function pollUntil<T>(opts: {
  fetcher: () => Promise<T>
  done: (value: T) => boolean
  intervalMs: number
  timeoutMs: number
  signal?: AbortSignal
  timeoutMessage: string
}): Promise<T> {
  const start = Date.now()
  // First check happens immediately so callers don't wait an extra interval
  // if the resource is already ready.
  // eslint-disable-next-line no-constant-condition
  while (true) {
    if (opts.signal?.aborted) throw new Error("aborted")
    const v = await opts.fetcher()
    if (opts.done(v)) return v
    if (Date.now() - start >= opts.timeoutMs) {
      throw new Error(opts.timeoutMessage)
    }
    await sleep(opts.intervalMs, opts.signal)
  }
}

export type GetMuxClientOptions = {
  /** Inject an SDK instance (used by tests). When omitted we construct one. */
  sdk?: MuxSdk
  /** Used by tests to force enabled=true with a fake SDK. */
  forceEnabled?: boolean
}

/**
 * Returns a Mux client. When credentials are missing returns a stub with
 * `enabled: false` whose `uploadAudio` rejects.
 */
export function getMuxClient(opts: GetMuxClientOptions = {}): MuxClient {
  const tokenId = config.MUX_TOKEN_ID
  const tokenSecret = config.MUX_TOKEN_SECRET
  const enabled =
    opts.forceEnabled === true || (tokenId !== "" && tokenSecret !== "")

  if (!enabled) {
    return {
      enabled: false,
      async uploadAudio() {
        throw new Error(
          "Mux client is disabled (MUX_TOKEN_ID/MUX_TOKEN_SECRET not set)",
        )
      },
    }
  }

  // Lazily construct so tests that pass `sdk` don't need real credentials.
  const sdk: MuxSdk =
    opts.sdk ??
    (new Mux({ tokenId, tokenSecret }) as unknown as MuxSdk)

  return {
    enabled: true,
    async uploadAudio({ bytes, mediaType, abortSignal }) {
      // 1. Create direct upload.
      const upload = await sdk.video.uploads.create({
        cors_origin: "*",
        new_asset_settings: {
          playback_policy: [config.MUX_PLAYBACK_POLICY],
          mp4_support: "none",
          video_quality: "basic",
        },
      })
      if (!upload.url) {
        throw new Error("Mux uploads.create returned no upload URL")
      }
      const uploadId = upload.id

      // 2. PUT the bytes. Bound by MUX_POLL_TIMEOUT_MS so a stalled signed
      // upload endpoint can't deadlock the segment pipeline.
      const interval = config.MUX_POLL_INTERVAL_MS
      const timeout = config.MUX_POLL_TIMEOUT_MS
      await putBytes(upload.url, bytes, mediaType, abortSignal, timeout)

      // 3. Poll the upload until asset_id is set.

      const polled = await pollUntil({
        fetcher: () => sdk.video.uploads.retrieve(uploadId),
        done: (u) => typeof u.asset_id === "string" && u.asset_id.length > 0,
        intervalMs: interval,
        timeoutMs: timeout,
        signal: abortSignal,
        timeoutMessage: `Mux upload did not produce an asset within ${timeout}ms`,
      })
      const assetId = polled.asset_id as string

      // 4. Poll the asset until status === "ready".
      const asset = await pollUntil({
        fetcher: () => sdk.video.assets.retrieve(assetId),
        done: (a) => a.status === "ready",
        intervalMs: interval,
        timeoutMs: timeout,
        signal: abortSignal,
        timeoutMessage: `Mux asset did not become ready within ${timeout}ms`,
      })

      const playback = asset.playback_ids?.[0]
      if (!playback || !playback.id) {
        throw new Error("Mux asset is ready but has no playback IDs")
      }

      return {
        assetId,
        playbackId: playback.id,
        playbackUrl: `https://stream.mux.com/${playback.id}.m3u8`,
      }
    },
  }
}
