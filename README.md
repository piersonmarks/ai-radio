# AI Radio

A 24/7 AI-hosted radio show. Two synthetic hosts (Maya and Theo) discuss topics injected by listeners, generated end-to-end on demand: events → topics → dialogue → speech → HLS playback in the browser.

Built as a hackathon demo. One process, in-memory state, no database.

## How it works

```
POST /events      ─►  unprocessed buffer  ─►  classifier (OpenAI)  ─►  priority queue
                                                                            │
                                                                            ▼
GET  /state    ◄─  in-memory state                              director loop
GET  /audio/…                                                              │
                                                                            ▼
                                       dialogue (OpenAI) → TTS (@speech-sdk/core)
                                                                            │
                                                                            ▼
                                                   audio bytes → Mux upload (HLS)
                                                                            │
                                                                            ▼
                                                         browser ◄── stream.mux.com/<id>.m3u8
                                                                  (hls.js / native HLS)
```

- **Classifier** — every 30s or when ≥10 events accumulate, an LLM call groups raw events into `Topic`s with priority scores.
- **Director loop** — pops the highest-priority topic, generates dialogue, renders audio, uploads to Mux, appends a segment. Generates filler from the show summary when the queue is empty. Targets ~60s of audio buffered ahead; pauses when full.
- **TTS** — `@speech-sdk/core`'s `generateConversation()` runs both hosts in parallel, RMS-levels them, inserts 200ms gaps, returns a single stitched WAV.
- **Delivery** — segments are uploaded to Mux via direct upload, polled until `ready`, served as HLS. Local `/audio/:id` is the dev/mock fallback when Mux credentials are absent or upload fails.
- **UI** — vanilla JS, polls `/state` every 4s, plays segments sequentially via `<audio>` (Safari) or vendored `hls.js` (Chrome/Firefox). Click ▶ Play once to satisfy autoplay restrictions; the rest is hands-off.

## Stack

- Node.js + TypeScript (ESM, strict)
- Fastify HTTP server
- OpenAI for classification, dialogue, summarization
- `@speech-sdk/core` for TTS (gateway or direct OpenAI)
- `@mux/mux-node` for audio delivery (HLS via direct upload)
- `hls.js` (vendored) for cross-browser playback
- Vitest for tests, ~174 across modules

## Setup

```bash
npm install
cp .env.example .env   # if present, else create .env
```

Populate `.env`:

```bash
LLM_PROVIDER=openai
OPENAI_API_KEY=sk-...

# TTS via @speech-sdk/core's direct OpenAI factory (uses OPENAI_API_KEY above)
TTS_MODEL_HOST_A=openai/gpt-4o-mini-tts
TTS_MODEL_HOST_B=openai/gpt-4o-mini-tts
TTS_VOICE_HOST_A=alloy
TTS_VOICE_HOST_B=onyx

# Mux delivery (optional — falls back to local /audio/:id without these)
MUX_TOKEN_ID=...
MUX_TOKEN_SECRET=...
```

`.env` is gitignored.

## Run

```bash
npm run dev          # tsx watch
npm test             # vitest
npm run typecheck    # tsc --noEmit
```

Open http://localhost:3000. Click **▶ Play**. Inject a topic via the form. Wait ~30–60s for the classifier debounce + dialogue + TTS + Mux transcode, and the segment plays in the browser.

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/events` | Inject a topic. Body: `{ content: string, author?: string }`. |
| `GET` | `/state` | Snapshot of `current_topic`, `upcoming`, `segments`, `show_summary`, `is_generating`, `last_error`. |
| `GET` | `/audio/:segmentId` | Local audio file (fallback path, dev/mock mode). |
| `GET` | `/stream` | Latest ready segment, or 204 when none. |
| `GET` | `/health` | `{ ok: true }`. |

## Layout

```
src/
  index.ts            Fastify bootstrap
  config.ts           Env parsing
  env.ts              dotenv loader
  state.ts            In-memory state + helpers
  priorityQueue.ts    Topic queue with merge/decay
  classifier.ts       Events → topics (LLM)
  dialogue.ts         Topic → speaker-labeled turns (LLM)
  summary.ts          Rolling show summary (LLM + deterministic fallback)
  director.ts         Show loop: dequeue → dialogue → TTS → segment → summary
  events/manual.ts    POST /events handler
  llm/index.ts        OpenAI / Anthropic / mock provider abstraction
  tts/index.ts        @speech-sdk/core wrapper + mock fallback
  audio/wav.ts        Pure-Node WAV helpers
  audio/assembler.ts  TTS → file → Mux upload → AudioSegment
  mux/index.ts        Mux direct upload + asset polling
  streamer.ts         GET /audio/:id, GET /stream
public/
  index.html
  app.js              Polling, segment playback, inject form
  styles.css
  vendor/hls.min.js   Vendored hls.light v1.5.20
```

## Design notes

- **In-memory only.** No persistence. Restarting the server resets state.
- **Provider mock fallback everywhere.** Missing OpenAI key → mock LLM that returns canned topic/dialogue/summary. Missing Mux token → segments served from local `/audio/:id`. Lets you boot and test the orchestration with zero credentials.
- **Buffer policy.** Director generates ahead until ~60s buffered, pauses, resumes when buffer drops. Avoids runaway generation and audible silence.
- **Decay.** Topic priorities decay 0.9× per minute. Topics drop below 0.05 are evicted unless playing.
- **Failure resilience.** TTS failures fall back to local serving. Summary update failure does not invalidate a published segment. Per-tick errors set `state.last_error` but do not halt the loop.

See `docs/plan.md` for the original design doc and decision log.
