import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./", import.meta.url)) },
  },
  test: {
    include: ["lib/**/*.test.ts"],
    environment: "node",
    // Postgres integration files share one test database and reset it in beforeAll.
    fileParallelism: false,
    env: { STORAGE_DIR: path.join(tmpdir(), "harnessbid-test-storage") },
  },
})
