import { describe, it, expect } from "vitest"
import { readFileSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

// Resolve the public/ directory relative to this test file so the test works
// regardless of the cwd vitest is invoked from. This file lives in src/, so
// public/ is one level up.
const __dirname = dirname(fileURLToPath(import.meta.url))
const publicDir = join(__dirname, "..", "public")

const appJs = readFileSync(join(publicDir, "app.js"), "utf8")
const indexHtml = readFileSync(join(publicDir, "index.html"), "utf8")

describe("public/app.js smoke", () => {
  it("calls GET /state", () => {
    expect(appJs).toMatch(/fetch\(["']\/state["']/)
  })

  it("re-polls with setTimeout(poll, ...)", () => {
    expect(appJs).toMatch(/setTimeout\(\s*poll\s*,/)
  })

  it("posts to /events with method POST", () => {
    expect(appJs).toMatch(/fetch\(["']\/events["']/)
    expect(appJs).toMatch(/method:\s*["']POST["']/)
  })

  it("dedupes seen segments via lastSegmentIds", () => {
    expect(appJs).toMatch(/lastSegmentIds/)
  })

  it("does not auto-play (gates on a started flag)", () => {
    // The user must click play before audio.play() is invoked.
    expect(appJs).toMatch(/started/)
  })

  it("handles HLS playback for .m3u8 URLs", () => {
    expect(appJs).toMatch(/m3u8/)
    expect(appJs).toMatch(/loadHls/)
  })
})

describe("vendored hls.js", () => {
  it("public/vendor/hls.min.js exists and is non-trivial", () => {
    const path = join(publicDir, "vendor", "hls.min.js")
    const stat = statSync(path)
    expect(stat.isFile()).toBe(true)
    expect(stat.size).toBeGreaterThan(50_000)
  })
})

describe("public/index.html smoke", () => {
  it("has an <audio> element", () => {
    expect(indexHtml).toMatch(/<audio/i)
  })

  it("has a <form> element", () => {
    expect(indexHtml).toMatch(/<form/i)
  })

  it("has an input named content", () => {
    expect(indexHtml).toMatch(/name=["']content["']/)
  })

  it("loads app.js as a module", () => {
    expect(indexHtml).toMatch(/src=["']\/app\.js["']/)
  })
})
