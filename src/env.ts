/**
 * Bootstrap dotenv before any module reads process.env. Imported as the very
 * first thing in src/index.ts and src/config.ts so config defaults can pick up
 * values from the local .env file.
 */
import { config as loadEnv } from "dotenv"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"

const here = dirname(fileURLToPath(import.meta.url))
const envPath = resolve(here, "..", ".env")
if (existsSync(envPath)) {
  loadEnv({ path: envPath })
}
