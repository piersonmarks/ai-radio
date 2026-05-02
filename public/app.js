// AI Radio browser UI — vanilla JS module.
// Polls /state, plays segments sequentially, posts injected topics to /events.

const STATE_POLL_MS = 4000

const audio = document.getElementById("audio")
const playBtn = document.getElementById("play-btn")
const statusEl = document.getElementById("status")
const nowTitle = document.getElementById("now-playing-title")
const nowDesc = document.getElementById("now-playing-desc")
const upcomingList = document.getElementById("upcoming-list")
const injectForm = document.getElementById("inject-form")
const injectFeedback = document.getElementById("inject-feedback")
const topicsCovered = document.getElementById("topics-covered")

let started = false // user-clicked-play (autoplay gate)
let segmentQueue = [] // ordered AudioSegment[]
let lastSegmentIds = new Set() // for dedupe
let currentSegmentId = null

function updatePlayBtn() {
  playBtn.textContent = audio.paused ? "▶ Play" : "⏸ Pause"
}

playBtn.addEventListener("click", () => {
  if (!started) {
    started = true
    if (audio.src) {
      audio.play().catch(() => {})
    } else {
      playNextSegment()
    }
    return
  }
  if (audio.paused) {
    audio.play().catch(() => {})
  } else {
    audio.pause()
  }
})

audio.addEventListener("play", updatePlayBtn)
audio.addEventListener("pause", updatePlayBtn)

audio.addEventListener("ended", () => {
  currentSegmentId = null
  playNextSegment()
  updatePlayBtn()
})

audio.addEventListener("error", () => {
  // Skip the broken segment, try next.
  currentSegmentId = null
  playNextSegment()
  updatePlayBtn()
})

function playNextSegment() {
  const next = segmentQueue.shift()
  if (!next) return
  currentSegmentId = next.id
  audio.src = next.audio_url
  if (started) audio.play().catch(() => {})
}

async function poll() {
  try {
    const res = await fetch("/state", { headers: { accept: "application/json" } })
    if (!res.ok) throw new Error("state " + res.status)
    const state = await res.json()
    renderState(state)
    enqueueNewSegments(state.segments || [])
    if (state.last_error) {
      statusEl.textContent = "error: " + state.last_error
      statusEl.className = "status error"
    } else if (state.is_generating) {
      statusEl.textContent = "generating…"
      statusEl.className = "status generating"
    } else {
      statusEl.textContent = "ready"
      statusEl.className = "status"
    }
  } catch (e) {
    statusEl.textContent = "disconnected — retrying"
    statusEl.className = "status error"
  } finally {
    setTimeout(poll, STATE_POLL_MS)
  }
}

function renderState(state) {
  // Now playing
  if (state.current_topic) {
    nowTitle.textContent = state.current_topic.title || "—"
    nowDesc.textContent = state.current_topic.description || ""
  } else {
    nowTitle.textContent = "—"
    nowDesc.textContent = ""
  }

  // Upcoming top 3
  upcomingList.innerHTML = ""
  const upcoming = Array.isArray(state.upcoming) ? state.upcoming : []
  for (const t of upcoming.slice(0, 3)) {
    const li = document.createElement("li")
    const left = document.createElement("span")
    left.className = "topic-title"
    left.textContent = t.title || "(untitled)"
    const right = document.createElement("span")
    right.className = "priority"
    const score = typeof t.priority_score === "number" ? t.priority_score : 0
    right.textContent = score.toFixed(2)
    li.append(left, right)
    upcomingList.append(li)
  }

  // Topics covered (recent show summary)
  topicsCovered.innerHTML = ""
  const covered = (state.show_summary && state.show_summary.topics_covered) || []
  for (const item of covered) {
    const li = document.createElement("li")
    li.textContent = item.brief || ""
    topicsCovered.append(li)
  }
}

function enqueueNewSegments(segments) {
  // Note: lastSegmentIds grows unbounded in this set, but is bounded in
  // practice by the server-side segment retention cap.
  for (const s of segments) {
    if (lastSegmentIds.has(s.id)) continue
    if (s.status !== "ready") {
      // Mark seen so we don't enqueue a later "failed" repeat.
      lastSegmentIds.add(s.id)
      continue
    }
    lastSegmentIds.add(s.id)
    segmentQueue.push(s)
  }
  if (!audio.src && started) playNextSegment()
}

injectForm.addEventListener("submit", async (e) => {
  e.preventDefault()
  const fd = new FormData(injectForm)
  const body = { content: String(fd.get("content") || "") }
  const author = fd.get("author")
  if (typeof author === "string" && author.trim()) body.author = author.trim()
  injectFeedback.textContent = "…"
  injectFeedback.className = "feedback"
  try {
    const res = await fetch("/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok && data && data.ok) {
      injectFeedback.textContent = "queued ✓"
      injectFeedback.className = "feedback ok"
      injectForm.reset()
    } else {
      injectFeedback.textContent = (data && data.error) || "error"
      injectFeedback.className = "feedback error"
    }
  } catch (err) {
    injectFeedback.textContent = "network error"
    injectFeedback.className = "feedback error"
  }
})

poll()
