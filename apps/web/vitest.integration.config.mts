import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Real integration tests (Next.js client <-> running Python analytics service).
 * Run with `pnpm test:integration`. Never reads .env files.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(
        new URL("./src/test/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.integration.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
