/**
 * Tiny pure-Node WAV helpers used by the mock TTS synthesizer.
 *
 * Format: 16-bit signed PCM, mono. Files produced here are byte-stable so
 * tests can assert exact lengths / RIFF headers.
 *
 * Not used on the real-SDK code path — `generateConversation` returns a
 * stitched buffer already.
 */

const HEADER_SIZE = 44

/**
 * Build a `durationMs`-long Int16Array of silence at the given sample rate.
 */
export function silence(durationMs: number, sampleRate: number): Int16Array {
  if (durationMs < 0) throw new Error("silence: durationMs must be >= 0")
  const samples = Math.round((durationMs / 1000) * sampleRate)
  return new Int16Array(samples)
}

/**
 * Build a `durationMs`-long Int16Array of a sine wave at `freqHz`.
 * Amplitude is fixed at ~25% of full scale to avoid clipping when concatenated.
 */
export function sine(
  durationMs: number,
  sampleRate: number,
  freqHz: number,
): Int16Array {
  if (durationMs < 0) throw new Error("sine: durationMs must be >= 0")
  const samples = Math.round((durationMs / 1000) * sampleRate)
  const out = new Int16Array(samples)
  const amplitude = Math.floor(0x7fff * 0.25)
  const twoPi = Math.PI * 2
  for (let i = 0; i < samples; i++) {
    out[i] = Math.round(amplitude * Math.sin((twoPi * freqHz * i) / sampleRate))
  }
  return out
}

/**
 * Wrap raw PCM `samples` (16-bit mono) in a canonical 44-byte RIFF/WAVE header.
 */
export function writeWav(samples: Int16Array, sampleRate: number): Uint8Array {
  const numChannels = 1
  const bitsPerSample = 16
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8
  const blockAlign = (numChannels * bitsPerSample) / 8
  const dataSize = samples.byteLength
  const chunkSize = 36 + dataSize

  const buf = new ArrayBuffer(HEADER_SIZE + dataSize)
  const view = new DataView(buf)

  // RIFF chunk descriptor
  writeAscii(view, 0, "RIFF")
  view.setUint32(4, chunkSize, true)
  writeAscii(view, 8, "WAVE")

  // fmt subchunk
  writeAscii(view, 12, "fmt ")
  view.setUint32(16, 16, true) // PCM subchunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, numChannels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, byteRate, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, bitsPerSample, true)

  // data subchunk
  writeAscii(view, 36, "data")
  view.setUint32(40, dataSize, true)

  // PCM samples
  const pcmBytes = new Uint8Array(samples.buffer, samples.byteOffset, dataSize)
  const out = new Uint8Array(buf)
  out.set(pcmBytes, HEADER_SIZE)
  return out
}

/**
 * Read sample rate and PCM data length out of a 44-byte WAV header. Returns
 * null if the buffer doesn't look like a canonical 16-bit PCM WAV.
 */
export function readWavHeader(
  buf: Uint8Array,
): { sampleRate: number; dataSize: number; numChannels: number; bitsPerSample: number } | null {
  if (buf.length < HEADER_SIZE) return null
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (readAscii(view, 0, 4) !== "RIFF") return null
  if (readAscii(view, 8, 4) !== "WAVE") return null
  if (readAscii(view, 12, 4) !== "fmt ") return null
  const numChannels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bitsPerSample = view.getUint16(34, true)
  // We only emit data subchunk at offset 36 from writeWav, but tolerate other
  // layouts by scanning forward to find the "data" tag.
  let offset = 36
  while (offset + 8 <= buf.length) {
    const tag = readAscii(view, offset, 4)
    const size = view.getUint32(offset + 4, true)
    if (tag === "data") {
      return { sampleRate, dataSize: size, numChannels, bitsPerSample }
    }
    offset += 8 + size
  }
  return null
}

/**
 * Concatenate multiple WAV buffers that share format. Strips per-file headers
 * and rebuilds a single header sized for the combined PCM payload.
 *
 * Assumes all inputs are 16-bit mono and share the same sample rate (the rate
 * of the first input wins).
 */
export function concatWav(parts: Uint8Array[]): Uint8Array {
  if (parts.length === 0) return writeWav(new Int16Array(0), 22050)
  if (parts.length === 1) return parts[0]!.slice()

  let sampleRate = 22050
  const pcmChunks: Uint8Array[] = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!
    const header = readWavHeader(part)
    if (!header) {
      // Treat as raw PCM if header is missing; consume entire buffer.
      pcmChunks.push(part)
      continue
    }
    if (i === 0) sampleRate = header.sampleRate
    // PCM data starts after the 44-byte canonical header in our writeWav.
    // Locate the data offset robustly by scanning, mirroring readWavHeader.
    const dataOffset = findDataOffset(part)
    if (dataOffset < 0) continue
    pcmChunks.push(part.subarray(dataOffset, dataOffset + header.dataSize))
  }

  const totalLength = pcmChunks.reduce((sum, c) => sum + c.byteLength, 0)
  const combined = new Int16Array(totalLength / 2)
  let pos = 0
  for (const chunk of pcmChunks) {
    const view = new Int16Array(
      chunk.buffer,
      chunk.byteOffset,
      Math.floor(chunk.byteLength / 2),
    )
    combined.set(view, pos)
    pos += view.length
  }
  return writeWav(combined, sampleRate)
}

function findDataOffset(buf: Uint8Array): number {
  if (buf.length < HEADER_SIZE) return -1
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let offset = 36
  while (offset + 8 <= buf.length) {
    const tag = readAscii(view, offset, 4)
    const size = view.getUint32(offset + 4, true)
    if (tag === "data") return offset + 8
    offset += 8 + size
  }
  return -1
}

function writeAscii(view: DataView, offset: number, s: string): void {
  for (let i = 0; i < s.length; i++) {
    view.setUint8(offset + i, s.charCodeAt(i) & 0xff)
  }
}

function readAscii(view: DataView, offset: number, length: number): string {
  let s = ""
  for (let i = 0; i < length; i++) {
    s += String.fromCharCode(view.getUint8(offset + i))
  }
  return s
}
