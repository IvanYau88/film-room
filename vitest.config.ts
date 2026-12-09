import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import { availableParallelism, totalmem } from "node:os";

// A test file that opens the embedded Postgres (PGlite) holds about 750 MB once its migrations have run, so the
// worker count follows memory as well as cores: one worker per 2 GB of RAM. Sized by cores alone, a 7.4 GB laptop
// ran seven such workers at once, and runs failed with workers killed, files in node_modules that could not be
// opened and timeouts, all from paging. On machines with the memory (CI's 16 GB runners and up) cores are the limit.
const RAM_PER_WORKER = 2 * 1024 ** 3;
const maxWorkers = Math.max(1, Math.min(availableParallelism() - 1, Math.floor(totalmem() / RAM_PER_WORKER)));

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    maxWorkers,
  },
});
