# AI Radio Show Implementation Plan

## Context

This repository is currently empty except for git metadata, so this plan assumes a greenfield local demo implementation.

The target is a 4-hour, solo-buildable v1:

- One local service process.
- Audio-only browser playback.
- Manual topic injection is the required demo path.
- YouTube live chat ingestion is optional and env-gated.
- No persistent database, no multi-tenant support, no production broadcast stack.

## Decisions Still Not Fully Figured Out

| Area | Gap in the spec | V1 decision | Notes |
| --- | --- | --- | --- |
| Runtime and app stack | The spec gives TypeScript types but no project stack. | Use Node.js + TypeScript with a single HTTP server and plain static HTML/JS. | This keeps backend, UI, and in-memory state in one process. |
| HTTP framework | No server framework chosen. | Use Fastify or Express. Prefer Fastify for typed request handling, but Express is acceptable if speed matters. | Avoid a frontend framework for v1. |
| Required event sources | YouTube is listed, but the demo requirement is judge topic injection. | Build manual `POST /events` first. Make YouTube optional behind `YOUTUBE_API_KEY` and `YOUTUBE_LIVE_CHAT_ID`. | Manual injection is the reliable hackathon path. |
| Topic classifier trigger | The spec asks timer vs count vs both. | Use both: run every 30 seconds or when 10 unprocessed events accumulate, whichever happens first. | Also cap each classification batch at 50 events. |
| Unprocessed event lifecycle | The spec does not define retry behavior when classification fails. | Keep events unprocessed if classifier fails; retry on the next trigger. Mark processed only after a valid topic response. | Add a max retained event count to prevent memory growth. |
| Classifier output reliability | Plain JSON from an LLM can be malformed. | Request JSON-only output, validate with a schema, retry once, then log and keep the batch unprocessed. | Do not let malformed classifier output crash the loop. |
| Topic merge scoring | The spec says bump priority but not how. | Merge by exact `topic_id`; union `event_ids`; set `priority_score = min(1, max(existing, incoming) + 0.1)`. | Keep fuzzy duplicate detection out of v1. |
| Priority decay | The spec proposes 0.9 per minute but asks how aggressive it should be. | Use 0.9 per minute. Drop topics below 0.05 unless they are currently playing. | This is simple and easy to demo. |
| Dialogue generation strategy | The spec asks single LLM call vs per-turn agents. | Use one LLM call that writes both hosts. | It is faster, cheaper, and less likely to cause show gaps. |
| Empty queue behavior | Filler, music, or running jokes are all mentioned. | Generate filler host banter from the show summary and running jokes. | No ambient music in v1 unless already available as an asset. |
| Director lookahead | The spec asks whether to pre-generate next audio. | Keep a target audio buffer of about 60 seconds and start generating the next segment when buffer drops below 20 seconds. | Strict on-demand generation risks audible pauses. |
| Audio format | The spec allows mp3 or wav but examples say `audio/mpeg`. | Prefer WAV internally for simple concatenation. Serve whatever the TTS provider returns if already browser-playable. | If the provider only returns MP3, use ffmpeg or provider-side stitching. |
| Audio concatenation | MP3 byte concatenation is unreliable. | Concatenate WAV buffers with 200ms generated silence. If using MP3-only TTS, use ffmpeg concat. | This should be hidden behind an `AudioAssembler` module. |
| Streaming semantics | `GET /stream` returning "latest N seconds" can replay audio during browser polling. | Store one audio segment per topic. UI polls `/state` for new segment URLs and plays them in order. Keep `GET /stream` as a latest-segment compatibility endpoint. | This is simpler than HLS and avoids repeated playback. |
| TTS provider contract | "Waveform" is named, but request shape, auth, output format, and voice IDs are not specified. | Implement a provider interface and require env vars for the real provider. Include a mock/dev provider for integration testing. | This is the main external dependency that needs concrete credentials/docs before real audio works. |
| TTS failure policy | The spec says skip failed turns but not how many failures are acceptable. | Skip individual failed turns. If every turn fails, generate a short fallback spoken line or mark the topic failed and continue. | The director loop must not stop on provider errors. |
| Backpressure | The spec asks whether rate limiting is needed. | Add minimal bounds: validate event length, cap retained events, cap unprocessed events, and reject very large request bodies. | No auth/rate limiting unless the demo server is exposed publicly. |
| State endpoint shape | `/state` is defined only at a high level. | Include `current_topic`, `upcoming`, `show_summary`, `segments`, `is_generating`, and last error fields. | The UI should not need to infer backend state. |
| Demo startup | The spec does not say whether the show starts silently or with filler. | Start the director immediately. If the queue is empty, generate filler so the browser has audio soon after launch. | Also seed optional synthetic events in dev mode if useful. |

## Architecture Choice for V1

Build a single Node.js TypeScript app:

```text
src/
  index.ts                 # Server bootstrap and timer startup
  config.ts                # Env parsing and defaults
  types.ts                 # Event, Topic, Turn, ShowSummary, AudioSegment
  state.ts                 # In-memory state container
  events/
    manual.ts              # POST /events handling
    youtube.ts             # Optional YouTube polling adapter
  classifier.ts            # Event batch to Topic[]
  priorityQueue.ts         # Sorted in-memory queue
  dialogue.ts              # Topic + summary to Turn[]
  summary.ts               # ShowSummary updater
  director.ts              # Main show loop and buffer policy
  tts/
    index.ts               # Provider interface and selection
    waveform.ts            # Real Waveform provider, env-gated
    elevenlabs.ts          # Optional fallback provider
    mock.ts                # Dev/test provider
  audio/
    assembler.ts           # Turn audio + silence to one segment
    wav.ts                 # WAV helpers if using PCM/WAV
  streamer.ts              # Audio segment registry and stream routes
public/
  index.html
  app.js
  styles.css
data/
  audio/                   # Generated local audio files, gitignored
docs/
  plan.md
```

Recommended npm scripts:

```json
{
  "dev": "tsx watch src/index.ts",
  "start": "tsx src/index.ts",
  "test": "vitest run",
  "typecheck": "tsc --noEmit"
}
```

## Environment Variables

Use env vars instead of hard-coded provider choices:

```bash
PORT=3000

LLM_PROVIDER=openai        # openai | anthropic | mock
CLASSIFIER_MODEL=...
DIALOGUE_MODEL=...
SUMMARY_MODEL=...
OPENAI_API_KEY=...
ANTHROPIC_API_KEY=...

TTS_PROVIDER=waveform      # waveform | elevenlabs | mock
WAVEFORM_API_KEY=...
WAVEFORM_BASE_URL=...
WAVEFORM_MAYA_VOICE_ID=...
WAVEFORM_THEO_VOICE_ID=...
ELEVENLABS_API_KEY=...
ELEVENLABS_MAYA_VOICE_ID=...
ELEVENLABS_THEO_VOICE_ID=...

YOUTUBE_API_KEY=...
YOUTUBE_LIVE_CHAT_ID=...
```

If provider env vars are missing, the app should still boot in `mock` mode for UI and orchestration testing.

## Data Model

Use the spec's types with a few operational additions:

```ts
type Event = {
  id: string
  source: string
  timestamp: number
  content: string
  author?: string
  metadata?: Record<string, unknown>
}

type Topic = {
  topic_id: string
  title: string
  description: string
  event_ids: string[]
  priority_score: number
  created_at: number
  status: "queued" | "playing" | "done" | "failed"
}

type Turn = {
  speaker: "HOST_A" | "HOST_B"
  text: string
}

type ShowSummary = {
  topics_covered: { topic_id: string; brief: string }[]
  show_tone: string
  running_jokes: string[]
}

type AudioSegment = {
  id: string
  topic_id: string
  audio_url: string
  duration_ms: number
  created_at: number
  status: "ready" | "playing" | "played" | "failed"
}
```

## API Plan

### POST /events

Accepts:

```json
{
  "content": "Judge-injected topic text",
  "author": "optional"
}
```

Behavior:

- Validate `content` is a non-empty string under a configured max length.
- Create an `Event` with `source: "manual"`.
- Push it into the unprocessed event buffer.
- If unprocessed count is now at least 10, trigger classification.
- Return `{ "ok": true, "event_id": "..." }`.

### GET /state

Returns:

```json
{
  "current_topic": null,
  "upcoming": [],
  "show_summary": {},
  "segments": [],
  "is_generating": false,
  "last_error": null
}
```

The browser polls this every 3 to 5 seconds.

### GET /stream

Compatibility endpoint:

- Return the latest ready audio segment as `audio/wav` or `audio/mpeg`.
- Return `204 No Content` if no audio exists yet.

### GET /audio/:segmentId

Preferred browser playback endpoint:

- Return a specific generated segment.
- The UI uses `/state.segments` to play segments in order and avoid replaying old audio.

## Implementation Steps

### 1. Scaffold the project

- Add `package.json`, `tsconfig.json`, `.gitignore`, and base directories.
- Add server bootstrap with health route and static file serving.
- Add typed config parsing with sensible defaults.

Done when:

- `npm run dev` starts a local server.
- `GET /state` returns an empty initial state.
- `public/index.html` loads in the browser.

### 2. Implement core state and priority queue

- Add shared types.
- Implement `PriorityQueue.enqueue`, `dequeue`, `peek`, and `decay`.
- Merge topics by exact `topic_id`.
- Cap queue size if needed for safety.

Done when:

- Unit tests cover enqueue ordering, merge behavior, dequeue, peek, and decay.

### 3. Implement manual event ingestion

- Add `POST /events`.
- Store unprocessed events in memory.
- Trigger classifier when 10 events accumulate.
- Add a development UI form that posts to `/events`.

Done when:

- A curl request creates an event.
- The UI can inject a topic.
- `/state` shows ingestion or classification activity once wired.

### 4. Implement classifier

- Add `classifyEvents(events: Event[]): Promise<Topic[]>`.
- Create a strict prompt that returns only JSON.
- Validate the parsed response.
- On success, enqueue topics and mark source events processed.
- On failure, leave events unprocessed and retry later.
- Add timer trigger every 30 seconds.

Done when:

- Synthetic manual events become queued topics within 30 seconds.
- Invalid model output does not crash the process.

### 5. Implement dialogue generator

- Add host persona prompt for Maya and Theo.
- Generate 60 to 90 seconds of speaker-labeled dialogue.
- Parse `HOST_A:` and `HOST_B:` lines into turns.
- Validate that both hosts appear.
- Retry once or use a short fallback if parsing fails.

Done when:

- A queued topic produces a parsed list of turns.
- Logs show distinct host dialogue for each topic.

### 6. Implement show summary updater

- Add `updateSummary(showSummary, topic, turns)`.
- Use a cheap LLM call when available.
- Fallback to a deterministic one-sentence summary from `topic.title` and `topic.description`.
- Keep only the last 5 covered topics.

Done when:

- `/state.show_summary` updates after each generated segment.
- Summary length remains bounded.

### 7. Implement TTS and audio assembly

- Add `TtsProvider` interface:

```ts
interface TtsProvider {
  synthesize(turn: Turn): Promise<{ data: Buffer; mimeType: string; duration_ms?: number }>
}
```

- Implement `mock` provider first so the rest of the app can be tested.
- Implement Waveform provider once API details and voice IDs are available.
- Optionally implement ElevenLabs as fallback.
- Render all turns in parallel.
- Skip failed turns and assemble the successful turns in order.
- Insert about 200ms silence between turns.

Done when:

- A topic produces a playable audio file in `data/audio`.
- One failed turn does not fail the whole topic.

### 8. Implement show director

- Start one guarded async loop at server startup.
- If queue has a topic, dequeue it and mark as playing.
- If queue is empty, create a filler topic from the show summary.
- Generate dialogue, render audio, append segment, update summary.
- Keep the generated audio buffer near the target level instead of generating infinitely.

Done when:

- Injected topics are picked up within 60 seconds.
- Empty queue still produces filler audio.
- The director cannot start duplicate loops.

### 9. Implement browser UI

- Single page with:
  - Audio playback controls.
  - Now playing label.
  - Upcoming queue, top 3 topics with priority.
  - Inject topic form.
  - Optional current dialogue/subtitle area.
- Poll `/state` every 3 to 5 seconds.
- Enqueue new segment URLs from `/state.segments`.
- Play segments sequentially.

Done when:

- The page can inject a topic and later play generated host audio.
- Upcoming and now-playing state update without refresh.

### 10. Add optional YouTube adapter

- Implement `EventAdapter` contract.
- Poll `liveChatMessages.list` every 5 seconds when env vars are present.
- Map messages into the common `Event` schema.
- Deduplicate by YouTube message id.
- Keep it disabled by default.

Done when:

- The app still works without YouTube env vars.
- With env vars present, chat messages enter the same event path as manual events.

## Demo Flow

1. Start the server.
2. Open the browser UI.
3. Wait for initial filler audio or inject a first topic.
4. Inject 3 to 4 judge topics through the form.
5. Confirm each injected event appears in the queue, then becomes now playing.
6. Let the hosts cover the topic and transition to the next one.

Target demo behavior:

- Topic injection to queued topic: under 30 seconds.
- Topic injection to generated audio: under 60 seconds when providers are responsive.
- UI remains usable if one provider call fails.

## Test Plan

Minimum automated tests:

- Priority queue ordering, merge, decay, and dequeue.
- Dialogue parser handles normal labels, blank lines, and malformed lines.
- Classifier response validator rejects malformed JSON and out-of-range scores.
- `/events` validates input and stores a manual event.
- TTS assembly preserves turn order when synthesis resolves out of order.

Manual checks:

- `npm run typecheck`
- `npm test`
- `npm run dev`
- Inject a manual topic and verify `/state` changes.
- Verify a generated audio URL is playable in the browser.
- Kill or mock-fail one TTS turn and verify the topic still produces audio.

## Risks To Watch During Implementation

- Real TTS provider details are underspecified. Build the provider interface and mock first.
- Browser autoplay may be blocked until user interaction. The UI should show a play button.
- A "latest N seconds" `/stream` endpoint can create repeated audio on polling. Prefer segment playback.
- LLM JSON parsing failures are likely. Validate and retry once.
- TTS latency can create silence. Start generating the next segment before the current one ends.
- YouTube setup can consume the whole hackathon. Keep it optional.

## Acceptance Criteria

The v1 is complete when:

- `POST /events` accepts a manual topic.
- The classifier turns events into queued topics.
- The director picks topics and generates host dialogue.
- TTS turns the dialogue into browser-playable audio.
- The browser UI plays the generated show and shows now-playing/upcoming state.
- Injected topics can be heard within about one minute under normal provider latency.
- The app can run in mock mode without external API keys for development.
