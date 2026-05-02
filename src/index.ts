import "./env.js"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import Fastify from "fastify"
import fastifyStatic from "@fastify/static"
import { config } from "./config.js"
import { snapshotState } from "./state.js"
import { registerEventRoutes } from "./events/manual.js"
import { registerStreamRoutes } from "./streamer.js"
import { startClassifierLoop } from "./classifier.js"
import { createDirector } from "./director.js"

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

  app.get("/state", async () => snapshotState())

  await registerEventRoutes(app)
  await registerStreamRoutes(app)

  // Long-running classification orchestration. v1: no graceful shutdown.
  startClassifierLoop()

  // Show director: drives dialogue → audio → summary loop. Must start last
  // so the rest of the app is wired before it begins generating.
  const director = createDirector()
  director.start()
  app.addHook("onClose", async () => {
    await director.stop()
  })

  try {
    await app.listen({ port: config.PORT, host: "0.0.0.0" })
    app.log.info(`AI Radio listening on http://0.0.0.0:${config.PORT}`)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

main()
