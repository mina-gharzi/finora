import "server-only";

import { SignJWT } from "jose";
import { z } from "zod";
import { isProduction } from "@/lib/env";
import { logger } from "@/lib/logger";

const SERVICE_ISSUER = "finora-web";
const SERVICE_AUDIENCE = "analytics";
const SERVICE_ALGORITHM = "HS256";
const TOKEN_LIFETIME_SECONDS = 30;
const REQUEST_TIMEOUT_MS = 3000;
const MIN_SECRET_BYTES = 32;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;

export type AnalyticsUnavailableReason =
  | "not_configured"
  | "timeout"
  | "unauthorized"
  | "bad_response"
  | "payload_limit"
  | "error";

export type AnalyticsResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: AnalyticsUnavailableReason };

type AnalyticsConfig = {
  baseUrl: string;
  secret: string;
};

function unavailable<T>(reason: AnalyticsUnavailableReason): AnalyticsResult<T> {
  return { ok: false, reason };
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function isLocalhost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function readConfig(): AnalyticsConfig | null {
  const rawUrl = process.env.ANALYTICS_URL?.trim();
  const secret = process.env.ANALYTICS_SERVICE_SECRET ?? "";

  if (!rawUrl || !secret) {
    return null;
  }
  if (Buffer.byteLength(secret, "utf8") < MIN_SECRET_BYTES) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }
  if (isProduction() && url.protocol !== "https:" && !isLocalhost(url.hostname)) {
    return null;
  }

  return { baseUrl: url.toString().replace(/\/+$/, ""), secret };
}

export async function signAnalyticsToken(secret: string, nowSeconds?: number): Promise<string> {
  const iat = nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + TOKEN_LIFETIME_SECONDS;
  return new SignJWT({})
    .setProtectedHeader({ alg: SERVICE_ALGORITHM })
    .setIssuer(SERVICE_ISSUER)
    .setAudience(SERVICE_AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(secret));
}

function normalizePath(path: string): string | null {
  if (
    !path.startsWith("/") ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("\\") ||
    path.includes("%")
  ) {
    return null;
  }

  const segments = path.split("/").slice(1);
  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment.length === 0 || segment === "." || segment === ".." || !SAFE_PATH_SEGMENT.test(segment),
    )
  ) {
    return null;
  }

  return path;
}

function buildAnalyticsUrl(baseUrl: string, path: string): string | null {
  let base: URL;
  let url: URL;
  try {
    base = new URL(baseUrl);
    url = new URL(`${baseUrl}${path}`);
  } catch {
    return null;
  }

  if (url.origin !== base.origin || url.search || url.hash || url.username || url.password) {
    return null;
  }

  const basePath = base.pathname.replace(/\/+$/, "");
  const expectedPath = `${basePath}${path}`;
  if (url.pathname !== expectedPath) {
    return null;
  }

  return url.toString();
}

type AnalyticsRequestInit = {
  method: "GET" | "POST";
  body?: unknown;
};

async function requestAnalytics<T>(
  path: string,
  schema: z.ZodType<T>,
  init: AnalyticsRequestInit,
): Promise<AnalyticsResult<T>> {
  const normalizedPath = normalizePath(path);
  if (!normalizedPath) {
    logger.warn("analytics.request.failed", { path, reason: "error" });
    return unavailable("error");
  }

  const config = readConfig();
  if (!config) {
    logger.info("analytics.request.unavailable", {
      path: normalizedPath,
      reason: "not_configured",
    });
    return unavailable("not_configured");
  }

  const requestUrl = buildAnalyticsUrl(config.baseUrl, normalizedPath);
  if (!requestUrl) {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      reason: "error",
    });
    return unavailable("error");
  }

  let token: string;
  try {
    token = await signAnalyticsToken(config.secret);
  } catch {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      reason: "error",
    });
    return unavailable("error");
  }

  let response: Response;
  try {
    const headers: Record<string, string> = {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    };
    let requestBody: string | undefined;
    if (init.body !== undefined) {
      headers["content-type"] = "application/json";
      requestBody = JSON.stringify(init.body);
    }
    response = await fetch(requestUrl, {
      method: init.method,
      headers,
      body: requestBody,
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    const reason: AnalyticsUnavailableReason = isTimeoutError(error) ? "timeout" : "error";
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      reason,
    });
    return unavailable(reason);
  }

  if (response.status >= 300 && response.status < 400) {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      status: response.status,
      reason: "bad_response",
    });
    return unavailable("bad_response");
  }

  if (response.status === 401) {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      status: response.status,
      reason: "unauthorized",
    });
    return unavailable("unauthorized");
  }

  if (!response.ok) {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      status: response.status,
      reason: "bad_response",
    });
    return unavailable("bad_response");
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    const reason: AnalyticsUnavailableReason = isTimeoutError(error) ? "timeout" : "bad_response";
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      status: response.status,
      reason,
    });
    return unavailable(reason);
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    logger.warn("analytics.request.failed", {
      path: normalizedPath,
      status: response.status,
      reason: "bad_response",
    });
    return unavailable("bad_response");
  }

  logger.info("analytics.request.succeeded", {
    path: normalizedPath,
    status: response.status,
  });
  return { ok: true, data: parsed.data };
}

export async function analyticsRequest<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<AnalyticsResult<T>> {
  return requestAnalytics(path, schema, { method: "GET" });
}

export async function analyticsPost<T>(
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
): Promise<AnalyticsResult<T>> {
  return requestAnalytics(path, schema, { method: "POST", body });
}
