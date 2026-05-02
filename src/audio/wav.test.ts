import { describe, expect, it } from "vitest"
import { concatWav, readWavHeader, silence, sine, writeWav } from "./wav.js"

describe("silence", () => {
  it("returns the expected number of samples", () => {
    const s = silence(100, 22050)
    // 0.1s * 22050 = 2205 samples
    expect(s.length).toBe(2205)
    // All zeros
    let total = 0
    for (let i = 0; i < s.length; i++) total += s[i]!
    expect(total).toBe(0)
  })

  it("returns an empty array for 0ms", () => {
    expect(silence(0, 22050).length).toBe(0)
  })
})

describe("sine", () => {
  it("produces non-zero samples", () => {
    const s = sine(100, 22050, 440)
    expect(s.length).toBe(2205)
    let nonZero = 0
    for (let i = 0; i < s.length; i++) if (s[i] !== 0) nonZero++
    expect(nonZero).toBeGreaterThan(0)
  })
})

describe("writeWav", () => {
  it("starts with RIFF and contains WAVE", () => {
    const wav = writeWav(silence(50, 22050), 22050)
    const head = String.fromCharCode(...Array.from(wav.subarray(0, 4)))
    const wave = String.fromCharCode(...Array.from(wav.subarray(8, 12)))
    expect(head).toBe("RIFF")
    expect(wave).toBe("WAVE")
  })

  it("has the right total length for the given sample count", () => {
    const samples = silence(100, 22050)
    const wav = writeWav(samples, 22050)
    // 44-byte header + samples * 2 bytes each
    expect(wav.length).toBe(44 + samples.length * 2)
  })

  it("encodes the sample rate in the header", () => {
    const wav = writeWav(silence(10, 22050), 22050)
    const header = readWavHeader(wav)
    expect(header).not.toBeNull()
    expect(header!.sampleRate).toBe(22050)
    expect(header!.numChannels).toBe(1)
    expect(header!.bitsPerSample).toBe(16)
  })
})

describe("concatWav", () => {
  it("produces a single WAV with combined PCM payload", () => {
    const a = writeWav(sine(100, 22050, 440), 22050)
    const b = writeWav(sine(100, 22050, 880), 22050)
    const combined = concatWav([a, b])

    // Combined PCM = 2 * 2205 samples = 4410 samples = 8820 bytes
    // Plus 44-byte header
    expect(combined.length).toBe(44 + 8820)
    const head = String.fromCharCode(...Array.from(combined.subarray(0, 4)))
    expect(head).toBe("RIFF")
    const header = readWavHeader(combined)
    expect(header).not.toBeNull()
    expect(header!.dataSize).toBe(8820)
    expect(header!.sampleRate).toBe(22050)
  })

  it("returns an empty WAV when given no parts", () => {
    const out = concatWav([])
    expect(out.length).toBeGreaterThanOrEqual(44)
    const head = String.fromCharCode(...Array.from(out.subarray(0, 4)))
    expect(head).toBe("RIFF")
  })

  it("returns a copy of the single part when given one", () => {
    const a = writeWav(silence(50, 22050), 22050)
    const out = concatWav([a])
    expect(out.length).toBe(a.length)
  })
})
