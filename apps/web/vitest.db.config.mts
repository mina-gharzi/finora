import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Real PostgreSQL tests. Run with `pnpm test:db` after migrations, against
 * E2E_DATABASE_URL only (never DATABASE_URL).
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
    include: ["src/**/*.db.test.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
