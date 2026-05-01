export type Event = {
  id: string
  source: string
  timestamp: number
  content: string
  author?: string
  metadata?: Record<string, unknown>
}

export type Topic = {
  topic_id: string
  title: string
  description: string
  event_ids: string[]
  priority_score: number
  created_at: number
  status: "queued" | "playing" | "done" | "failed"
}

export type Turn = { speaker: "HOST_A" | "HOST_B"; text: string }

export type ShowSummary = {
  topics_covered: { topic_id: string; brief: string }[]
  show_tone: string
  running_jokes: string[]
}

export type AudioSegment = {
  id: string
  topic_id: string
  audio_url: string
  duration_ms: number
  created_at: number
  status: "ready" | "playing" | "played" | "failed"
}
