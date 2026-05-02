/**
 * Centralized env parsing with defaults. Missing provider env vars must NOT
 * crash boot — the app should still start in mock mode.
 */

import "./env.js"

type LlmProvider = "openai" | "anthropic" | "mock"
type TtsProvider = "waveform" | "elevenlabs" | "mock"
type MuxPlaybackPolicy = "public" | "signed"

function readString(name: string, fallback = ""): string {
  const v = process.env[name]
  return v && v.length > 0 ? v : fallback
}

function readInt(name: string, fallback: number): number {
  const v = process.env[name]
  if (!v) return fallback
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? n : fallback
}

function readEnum<T extends string>(
  name: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const v = process.env[name]
  if (v && (allowed as readonly string[]).includes(v)) {
    return v as T
  }
  return fallback
}

export const config = {
  PORT: readInt("PORT", 3000),

  // LLM
  LLM_PROVIDER: readEnum<LlmProvider>(
    "LLM_PROVIDER",
    ["openai", "anthropic", "mock"] as const,
    "mock",
  ),
  CLASSIFIER_MODEL: readString("CLASSIFIER_MODEL", ""),
  DIALOGUE_MODEL: readString("DIALOGUE_MODEL", ""),
  SUMMARY_MODEL: readString("SUMMARY_MODEL", ""),
  OPENAI_API_KEY: readString("OPENAI_API_KEY", ""),
  ANTHROPIC_API_KEY: readString("ANTHROPIC_API_KEY", ""),

  // TTS
  TTS_PROVIDER: readEnum<TtsProvider>(
    "TTS_PROVIDER",
    ["waveform", "elevenlabs", "mock"] as const,
    "mock",
  ),
  WAVEFORM_API_KEY: readString("WAVEFORM_API_KEY", ""),
  WAVEFORM_BASE_URL: readString("WAVEFORM_BASE_URL", ""),
  WAVEFORM_MAYA_VOICE_ID: readString("WAVEFORM_MAYA_VOICE_ID", ""),
  WAVEFORM_THEO_VOICE_ID: readString("WAVEFORM_THEO_VOICE_ID", ""),
  ELEVENLABS_API_KEY: readString("ELEVENLABS_API_KEY", ""),
  ELEVENLABS_MAYA_VOICE_ID: readString("ELEVENLABS_MAYA_VOICE_ID", ""),
  ELEVENLABS_THEO_VOICE_ID: readString("ELEVENLABS_THEO_VOICE_ID", ""),

  // Speech SDK (Task 7) — gateway path uses one key for all providers; direct
  // path uses per-provider keys (e.g. OPENAI_API_KEY) read by the SDK factories.
  SPEECH_GATEWAY_API_KEY: readString("SPEECH_GATEWAY_API_KEY", ""),
  TTS_MODEL_HOST_A: readString("TTS_MODEL_HOST_A", "openai/gpt-4o-mini-tts"),
  TTS_MODEL_HOST_B: readString("TTS_MODEL_HOST_B", "openai/gpt-4o-mini-tts"),
  TTS_VOICE_HOST_A: readString("TTS_VOICE_HOST_A", "alloy"),
  TTS_VOICE_HOST_B: readString("TTS_VOICE_HOST_B", "onyx"),

  // YouTube (optional)
  YOUTUBE_API_KEY: readString("YOUTUBE_API_KEY", ""),
  YOUTUBE_LIVE_CHAT_ID: readString("YOUTUBE_LIVE_CHAT_ID", ""),

  // Bounds
  MAX_EVENT_CONTENT_LENGTH: readInt("MAX_EVENT_CONTENT_LENGTH", 2000),
  MAX_RETAINED_EVENTS: readInt("MAX_RETAINED_EVENTS", 1000),
  MAX_SEGMENTS_DISK: readInt("MAX_SEGMENTS_DISK", 100),

  // Mux audio delivery (Task 11)
  MUX_TOKEN_ID: readString("MUX_TOKEN_ID", ""),
  MUX_TOKEN_SECRET: readString("MUX_TOKEN_SECRET", ""),
  MUX_PLAYBACK_POLICY: readEnum<MuxPlaybackPolicy>(
    "MUX_PLAYBACK_POLICY",
    ["public", "signed"] as const,
    "public",
  ),
  MUX_POLL_INTERVAL_MS: readInt("MUX_POLL_INTERVAL_MS", 1500),
  MUX_POLL_TIMEOUT_MS: readInt("MUX_POLL_TIMEOUT_MS", 60_000),
} as const

export type Config = typeof config
