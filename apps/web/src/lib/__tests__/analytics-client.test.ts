/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeJwt } from "jose";
import { z } from "zod";
import {
  analyticsRequest,
  signAnalyticsToken,
} from "@/lib/analytics/client";

const SECRET = "test-analytics-secret-0123456789abcdef";
const BODY_MARKER = "super-sensitive-body-marker";

function capture(method: "info" | "warn" | "error" | "debug") {
  return vi.spyOn(console, method).mockImplementation(() => {});
}

let info: ReturnType<typeof capture>;
let warn: ReturnType<typeof capture>;
let errorSpy: ReturnType<typeof capture>;
let debug: ReturnType<typeof capture>;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.stubEnv("ANALYTICS_URL", "https://analytics.internal");
  vi.stubEnv("ANALYTICS_SERVICE_SECRET", SECRET);
  vi.stubEnv("NODE_ENV", "test");
  info = capture("info");
  warn = capture("warn");
  errorSpy = capture("error");
  debug = capture("debug");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function allConsoleOutput(): string {
  const calls = [...info.mock.calls, ...warn.mock.calls, ...errorSpy.mock.calls, ...debug.mock.calls];
  return calls.map((args) => args.map(String).join(" ")).join("\n");
}

describe("analyticsRequest", () => {
  it("returns ok on success and validates response with zod", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ value: 42 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const result = await analyticsRequest("/health-check", z.object({ value: z.number() }));

    expect(result).toEqual({ ok: true, data: { value: 42 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://analytics.internal/health-check");
    expect(init.method).toBe("GET");
    expect(init.cache).toBe("no-store");
    expect(init.redirect).toBe("manual");
    expect((init.headers as Record<string, string>).accept).toBe("application/json");
  });

  it("sends a per-request HS256 token with required claims and no user identifiers", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const before = Math.floor(Date.now() / 1000);
    await analyticsRequest("/x", z.object({ ok: z.boolean() }));
    const after = Math.floor(Date.now() / 1000);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const auth = (init.headers as Record<string, string>).authorization;
    expect(auth).toMatch(/^Bearer /);
    const token = auth.slice("Bearer ".length);
    const claims = decodeJwt(token);

    expect(claims.iss).toBe("finora-web");
    expect(claims.aud).toBe("analytics");
    expect(typeof claims.iat).toBe("number");
    expect(typeof claims.exp).toBe("number");
    expect((claims.exp as number) - (claims.iat as number)).toBe(30);
    expect(claims.iat as number).toBeGreaterThanOrEqual(before);
    expect(claims.iat as number).toBeLessThanOrEqual(after);
    expect(claims.sub).toBeUndefined();
    expect(claims.userId).toBeUndefined();
    expect(claims.email).toBeUndefined();
  });

  it("returns not_configured when URL is missing", async () => {
    vi.stubEnv("ANALYTICS_URL", "");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const result = await analyticsRequest("/x", z.object({}));
    expect(result).toEqual({ ok: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns not_configured when secret is missing", async () => {
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", "");
    const result = await analyticsRequest("/x", z.object({}));
    expect(result).toEqual({ ok: false, reason: "not_configured" });
  });

  it("returns not_configured when secret is too short", async () => {
    vi.stubEnv("ANALYTICS_SERVICE_SECRET", "short");
    const result = await analyticsRequest("/x", z.object({}));
    expect(result).toEqual({ ok: false, reason: "not_configured" });
  });

  it("returns not_configured when URL is invalid", async () => {
    vi.stubEnv("ANALYTICS_URL", "not-a-url");
    const result = await analyticsRequest("/x", z.object({}));
    expect(result).toEqual({ ok: false, reason: "not_configured" });
  });

  it("requires https in production except localhost", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ANALYTICS_URL", "http://analytics.internal");
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows http localhost in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ANALYTICS_URL", "http://localhost:8000");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const result = await analyticsRequest("/x", z.object({ ok: z.boolean() }));

    expect(result).toEqual({ ok: true, data: { ok: true } });
  });

  it("rejects unsafe paths and does not call fetch", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const badPaths = [
      "",
      "health",
      "//evil",
      "/../admin",
      "/foo/../../admin",
      "/./x",
      "/foo?x=1",
      "/foo#x",
      "/foo\\bar",
      "/foo%2fbar",
      "/foo%2Fbar",
      "/foo/",
      "/",
      "/..",
      "/.",
    ];

    for (const path of badPaths) {
      const result = await analyticsRequest(path, z.object({}));
      expect(result).toEqual({ ok: false, reason: "error" });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps requests within the configured base path", async () => {
    vi.stubEnv("ANALYTICS_URL", "https://analytics.internal/api");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    const result = await analyticsRequest("/health-check", z.object({ ok: z.boolean() }));

    expect(result).toEqual({ ok: true, data: { ok: true } });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://analytics.internal/api/health-check",
      expect.any(Object),
    );
  });

  it("returns timeout on abort/timeout errors and passes an abort signal", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockRejectedValue(
      Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    );

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "timeout" });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.signal as AbortSignal).aborted).toBe(false);
  });

  it("returns timeout when body read aborts", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 200 }));

    const result = await analyticsRequest("/x", z.object({ value: z.number() }));

    expect(result).toEqual({ ok: false, reason: "timeout" });
  });

  it("returns timeout when body read is aborted", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(Object.assign(new Error("aborted"), { name: "AbortError" }));
      },
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 200 }));

    const result = await analyticsRequest("/x", z.object({ value: z.number() }));

    expect(result).toEqual({ ok: false, reason: "timeout" });
  });

  it("returns unauthorized on 401", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ detail: "Unauthorized" }), { status: 401 }),
    );

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "unauthorized" });
  });

  it("returns bad_response on non-ok status", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("oops", { status: 500 }),
    );

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "bad_response" });
  });

  it("returns bad_response on invalid json", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("not json", { status: 200 }),
    );

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "bad_response" });
  });

  it("returns bad_response on schema mismatch", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ value: "nope" }), { status: 200 }),
    );

    const result = await analyticsRequest("/x", z.object({ value: z.number() }));

    expect(result).toEqual({ ok: false, reason: "bad_response" });
  });

  it("returns bad_response on redirect response", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://evil.example" } }),
    );

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "bad_response" });
  });

  it("returns error on unexpected fetch failure", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));

    const result = await analyticsRequest("/x", z.object({}));

    expect(result).toEqual({ ok: false, reason: "error" });
  });

  it("never logs token, secret, or response bodies", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ leaked: BODY_MARKER }), { status: 200 }),
    );

    await analyticsRequest("/safe-path", z.object({ leaked: z.string() }));
    // also trigger failures
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: BODY_MARKER }), { status: 401 }),
    );
    await analyticsRequest("/safe-path", z.object({ leaked: z.string() }));
    fetchMock.mockRejectedValueOnce(new Error("boom"));
    await analyticsRequest("/safe-path", z.object({ leaked: z.string() }));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const auth = (init.headers as Record<string, string>).authorization;
    expect(auth).toMatch(/^Bearer /);
    const token = auth.slice("Bearer ".length);

    const output = allConsoleOutput();
    expect(output).not.toContain(SECRET);
    expect(output).not.toContain(BODY_MARKER);
    expect(output).not.toContain("Bearer ");
    expect(output).not.toContain(token);
    // logs should still include safe metadata
    expect(output).toContain("analytics.request");
    expect(output).toContain("safe-path");
  });
});

describe("signAnalyticsToken", () => {
  it("creates a 30s token with the expected claims", async () => {
    const token = await signAnalyticsToken(SECRET, 1_700_000_000);
    const claims = decodeJwt(token);
    expect(claims).toMatchObject({
      iss: "finora-web",
      aud: "analytics",
      iat: 1_700_000_000,
      exp: 1_700_000_030,
    });
  });
});
