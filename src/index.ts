import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import Fastify from "fastify"
import fastifyStatic from "@fastify/static"
import { config } from "./config.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = resolve(__dirname, "..")
const publicDir = resolve(projectRoot, "public")

async function main() {
  const app = Fastify({ logger: true })

  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: "/",
  })

  app.get("/health", async () => ({ ok: true }))

  // NOTE: this is a temporary stub. Task 2 will replace it with state.ts-backed
  // values. Until then we return a hand-rolled empty initial state.
  app.get("/state", async () => ({
    current_topic: null,
    upcoming: [],
    show_summary: {
      topics_covered: [],
      show_tone: "",
      running_jokes: [],
    },
    segments: [],
    is_generating: false,
    last_error: null,
  }))

  try {
    await app.listen({ port: config.PORT, host: "0.0.0.0" })
    app.log.info(`AI Radio listening on http://0.0.0.0:${config.PORT}`)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

main()
