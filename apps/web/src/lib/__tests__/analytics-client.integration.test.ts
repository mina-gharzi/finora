/**
 * @vitest-environment node
 *
 * Real integration: Next.js analytics client <-> running Python FastAPI service.
 * Starts a real uvicorn process with a throwaway secret. No mocked fetch, no .env.
 */
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { analyticsPost } from "@/lib/analytics/client";
import { insightsResponseSchema } from "@/lib/analytics/insights";

const SECRET = "integration-test-secret-0123456789abcdef";
const WRONG_SECRET = "wrong-secret-but-still-32-bytes-long!!";

type ServiceProcess = ChildProcessByStdio<null, Readable, Readable>;

function repoRoot(): string {
  // apps/web/src/lib/__tests__ -> repo root
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../../../../..");
}

function pythonCommand(root: string): string {
  if (process.env.ANALYTICS_PYTHON) return process.env.ANALYTICS_PYTHON;
  const candidates =
    process.platform === "win32"
      ? [path.join(root, ".venv", "Scripts", "python.exe"), "python"]
      : [path.join(root, ".venv", "bin", "python"), "python3", "python"];
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate)) {
      if (existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  return "python";
}

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not resolve ephemeral port")));
        return;
      }
      server.close((err) => (err ? reject(err) : resolve(address.port)));
    });
  });
}

async function waitForHealth(baseUrl: string, child: ServiceProcess): Promise<void> {
  const deadline = Date.now() + 20_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Analytics service exited early with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1_000) });
      if (res.status === 200) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Analytics service did not become healthy: ${String(lastError)}`);
}

async function stopService(child: ServiceProcess): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill();
  const exited = await Promise.race([
    once(child, "exit").then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5_000)),
  ]);
  if (!exited && child.exitCode === null) {
    child.kill("SIGKILL");
    await once(child, "exit");
  }
}

const okPayload = {
  current: {
    income: 100,
    expense_count: 5,
    expenses: [{ category_id: "food", amount: 400 }],
  },
  previous: {
    income: 0,
    expense_count: 0,
    expenses: [],
  },
  budgets: [],
  days_elapsed: 10,
  days_in_period: 30,
};

const insufficientPayload = {
  current: {
    income: 0,
    expense_count: 1,
    expenses: [{ category_id: "food", amount: 10 }],
  },
  previous: {
    income: 0,
    expense_count: 0,
    expenses: [],
  },
  budgets: [],
  days_elapsed: 1,
  days_in_period: 30,
};

describe("analytics client <-> real python service", () => {
  let child: ServiceProcess;
  let baseUrl: string;
  let stdout = "";
  let stderr = "";

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "test");
    const root = repoRoot();
    const port = await freePort();
    baseUrl = `http://127.0.0.1:${port}`;
    const python = pythonCommand(root);

    child = spawn(
      python,
      ["-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(port)],
      {
        cwd: path.join(root, "services", "analytics"),
        env: {
          ...process.env,
          ANALYTICS_SERVICE_SECRET: SECRET,
          APP_ENV: "test",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    try {
      await waitForHealth(baseUrl, child);
    } catch (error) {
      const details = [String(error), stdout, stderr].filter(Boolean).join("\n");
      throw new Error(details);
    }
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (child) await stopService(child);
  });

  it("returns status ok with insights using the real schema/client (no mocked fetch)", async () => {
    vi.stubEnv("ANALYTICS_URL", baseUrl);
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", SECRET);

    const result = await analyticsPost("/insights", okPayload, insightsResponseSchema);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.status).toBe("ok");
    if (result.data.status !== "ok") return;
    expect(result.data.insights.length).toBeGreaterThan(0);
    expect(result.data.insights).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "TOP_CATEGORY",
          severity: "info",
          category_id: "food",
        }),
        expect.objectContaining({
          code: "OVERSPENDING",
          severity: "critical",
        }),
      ]),
    );
  });

  it("returns insufficient_data", async () => {
    vi.stubEnv("ANALYTICS_URL", baseUrl);
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", SECRET);

    const result = await analyticsPost("/insights", insufficientPayload, insightsResponseSchema);

    expect(result).toEqual({ ok: true, data: { status: "insufficient_data", insights: [] } });
  });

  it("maps wrong secret to unauthorized", async () => {
    vi.stubEnv("ANALYTICS_URL", baseUrl);
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", WRONG_SECRET);

    const result = await analyticsPost("/insights", okPayload, insightsResponseSchema);

    expect(result).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("maps service down to unavailable", async () => {
    const deadPort = await freePort();
    vi.stubEnv("ANALYTICS_URL", `http://127.0.0.1:${deadPort}`);
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", SECRET);

    const result = await analyticsPost("/insights", okPayload, insightsResponseSchema);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // Connection refused is surfaced as a generic unavailable error.
    expect(["error", "timeout"]).toContain(result.reason);
  });
});
