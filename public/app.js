// Dev UI stub for Task 3 — Task 9 will replace this with the real UI.
console.log("AI Radio UI loaded.")

const form = document.getElementById("inject")
const statusEl = document.getElementById("status")

if (form && statusEl) {
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault()
    const data = new FormData(form)
    const content = String(data.get("content") || "")
    const author = String(data.get("author") || "")
    const payload = { content }
    if (author) payload.author = author
    try {
      const res = await fetch("/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      })
      const json = await res.json()
      statusEl.textContent = `${res.status} ${JSON.stringify(json)}`
      if (res.ok) form.reset()
    } catch (err) {
      statusEl.textContent = `error: ${err && err.message ? err.message : err}`
    }
  })
}
