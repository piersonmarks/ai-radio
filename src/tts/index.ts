/**
 * TTS synthesizer abstraction (Task 7).
 *
 * Real path uses `@speech-sdk/core`'s `generateConversation` which already
 * does parallel render + RMS-leveling + silence stitching, so we hand it our
 * Turn[] verbatim and trust the returned bytes/mediaType.
 *
 * Selection rule (mirrors src/llm/index.ts):
 *   - SPEECH_GATEWAY_API_KEY non-empty → "speech-sdk" via gateway (one key,
 *     all providers).
 *   - else OPENAI_API_KEY non-empty → "speech-sdk" via direct OpenAI factory.
 *   - else → "mock" (warn-once). The mock produces a real, playable WAV so
 *     dev mode without keys still emits audio.
 */

import { generateConversation } from "@speech-sdk/core"
import type { ConversationTurn } from "@speech-sdk/core/types"
import { createOpenAI } from "@speech-sdk/core/providers"
import { config } from "../config.js"
import type { Turn } from "../types.js"
import { concatWav, silence, sine, writeWav } from "../audio/wav.js"

export type SynthesizeResult = {
  audio: Uint8Array
  mediaType: string
  perTurnFailed: number[]
}

export type Synthesizer = {
  name: "speech-sdk" | "mock"
  synthesizeConversation(turns: Turn[]): Promise<SynthesizeResult>
}

const MOCK_SAMPLE_RATE = 22050

function voiceForSpeaker(speaker: Turn["speaker"]): string {
  return speaker === "HOST_A" ? config.TTS_VOICE_HOST_A : config.TTS_VOICE_HOST_B
}

function modelForSpeaker(speaker: Turn["speaker"]): string {
  return speaker === "HOST_A" ? config.TTS_MODEL_HOST_A : config.TTS_MODEL_HOST_B
}

// ---------- Real synthesizer (gateway path) ----------

function makeGatewaySynthesizer(): Synthesizer {
  return {
    name: "speech-sdk",
    async synthesizeConversation(turns: Turn[]): Promise<SynthesizeResult> {
      const conversationTurns: ConversationTurn[] = turns.map((t) => ({
        model: modelForSpeaker(t.speaker),
        voice: voiceForSpeaker(t.speaker),
        text: t.text,
      }))
      const result = await generateConversation({
        turns: conversationTurns,
        gapMs: 200,
        maxConcurrency: 4,
        maxRetries: 2,
      })
      return {
        audio: result.audio.uint8Array,
        mediaType: result.audio.mediaType,
        perTurnFailed: [],
      }
    },
  }
}

// ---------- Real synthesizer (direct OpenAI factory) ----------

function makeOpenAIDirectSynthesizer(apiKey: string): Synthesizer {
  const openai = createOpenAI({ apiKey })
  return {
    name: "speech-sdk",
    async synthesizeConversation(turns: Turn[]): Promise<SynthesizeResult> {
      const conversationTurns: ConversationTurn[] = turns.map((t) => {
        const fullModel = modelForSpeaker(t.speaker)
        const slash = fullModel.indexOf("/")
        const modelId = slash >= 0 ? fullModel.slice(slash + 1) : fullModel
        return {
          model: openai(modelId),
          voice: voiceForSpeaker(t.speaker),
          text: t.text,
        }
      })
      const result = await generateConversation({
        turns: conversationTurns,
        gapMs: 200,
        maxConcurrency: 4,
        maxRetries: 2,
      })
      return {
        audio: result.audio.uint8Array,
        mediaType: result.audio.mediaType,
        perTurnFailed: [],
      }
    },
  }
}

// ---------- Mock synthesizer ----------

function mockTurnDurationMs(text: string): number {
  // Rough text-length heuristic, capped at 5s.
  const ms = Math.max(150, text.length * 50)
  return Math.min(ms, 5000)
}

function mockTurnWav(turn: Turn, index: number): Uint8Array {
  // Different speakers get different tones so the file is audibly varied
  // when played back. HOST_A tone is 220Hz, HOST_B is 330Hz; alternating
  // turns nudge the freq slightly so consecutive same-speaker turns differ.
  const baseHz = turn.speaker === "HOST_A" ? 220 : 330
  const hz = baseHz + (index % 4) * 5
  const samples = sine(mockTurnDurationMs(turn.text), MOCK_SAMPLE_RATE, hz)
  return writeWav(samples, MOCK_SAMPLE_RATE)
}

const mockSynthesizer: Synthesizer = {
  name: "mock",
  async synthesizeConversation(turns: Turn[]): Promise<SynthesizeResult> {
    const parts: Uint8Array[] = []
    const gap = writeWav(silence(200, MOCK_SAMPLE_RATE), MOCK_SAMPLE_RATE)
    for (let i = 0; i < turns.length; i++) {
      if (i > 0) parts.push(gap)
      parts.push(mockTurnWav(turns[i]!, i))
    }
    const audio = concatWav(parts)
    return { audio, mediaType: "audio/wav", perTurnFailed: [] }
  },
}

// ---------- Selector ----------

let warnedForMissingKey = false

export function getSynthesizer(): Synthesizer {
  if (config.SPEECH_GATEWAY_API_KEY.length > 0) {
    return makeGatewaySynthesizer()
  }
  if (config.OPENAI_API_KEY.length > 0) {
    return makeOpenAIDirectSynthesizer(config.OPENAI_API_KEY)
  }
  if (!warnedForMissingKey) {
    // eslint-disable-next-line no-console
    console.warn(
      "[tts] No SPEECH_GATEWAY_API_KEY or OPENAI_API_KEY set; using mock synthesizer.",
    )
    warnedForMissingKey = true
  }
  return mockSynthesizer
}

// Test-only exports: lets tests build a mock Synthesizer that fails specific
// turn indices without touching network.
export const __mockSynthesizerForTests = mockSynthesizer

export function __makeMockSynthesizerWithFailures(
  failedIndices: number[],
): Synthesizer {
  return {
    name: "mock",
    async synthesizeConversation(turns) {
      const parts: Uint8Array[] = []
      const gap = writeWav(silence(200, MOCK_SAMPLE_RATE), MOCK_SAMPLE_RATE)
      const failed: number[] = []
      const survivors: number[] = []
      for (let i = 0; i < turns.length; i++) {
        if (failedIndices.includes(i)) {
          failed.push(i)
          continue
        }
        survivors.push(i)
      }
      for (let s = 0; s < survivors.length; s++) {
        if (s > 0) parts.push(gap)
        parts.push(mockTurnWav(turns[survivors[s]!]!, survivors[s]!))
      }
      const audio = concatWav(parts)
      return { audio, mediaType: "audio/wav", perTurnFailed: failed }
    },
  }
}

export function __resetTtsWarnFlagForTests(): void {
  warnedForMissingKey = false
}
