const RATE_WINDOW_MS = 60_000;
const IP_RATE_LIMIT = 40;
const GLOBAL_RATE_LIMIT = 240;
const UPSTREAM_TIMEOUT_MS = 20_000;

const buckets = globalThis.__screenshotProxyBuckets ??= new Map();

const errorResponse = (status, error) =>
  Response.json(
    { error },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );

const pruneBuckets = (now) => {
  if (buckets.size < 1000) return;

  for (const [key, timestamps] of buckets) {
    const fresh = timestamps.filter((timestamp) => now - timestamp < RATE_WINDOW_MS);
    if (fresh.length) {
      buckets.set(key, fresh);
    } else {
      buckets.delete(key);
    }
  }
};

const hitRateLimit = (key, limit) => {
  const now = Date.now();
  pruneBuckets(now);
  const entries = (buckets.get(key) || []).filter((timestamp) => now - timestamp < RATE_WINDOW_MS);

  if (entries.length >= limit) {
    buckets.set(key, entries);
    return true;
  }

  entries.push(now);
  buckets.set(key, entries);
  return false;
};

const isPublicHostname = (hostname) => {
  const normalized = hostname.toLowerCase();

  if (!normalized.includes(".")) return false;
  if (normalized.includes(":")) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(normalized)) return false;
  if (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".internal") ||
    normalized.endsWith(".lan")
  ) {
    return false;
  }

  return true;
};

const validateTargetUrl = (value) => {
  if (!value || value.length > 2048) return null;

  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    if (!isPublicHostname(url.hostname)) return null;
    return url;
  } catch {
    return null;
  }
};

const hasSameOriginReferer = (request, requestUrl) => {
  const referer = request.headers.get("referer");
  if (!referer) return false;

  try {
    return new URL(referer).host === requestUrl.host;
  } catch {
    return false;
  }
};

export default {
  async fetch(request) {
    if (request.method !== "GET") {
      return errorResponse(405, "method_not_allowed");
    }

    const requestUrl = new URL(request.url);

    if (!hasSameOriginReferer(request, requestUrl)) {
      return errorResponse(403, "forbidden");
    }

    const forwardedFor = request.headers.get("x-forwarded-for") || "unknown";
    const clientIp = forwardedFor.split(",")[0].trim() || "unknown";

    if (hitRateLimit("global", GLOBAL_RATE_LIMIT) || hitRateLimit(`ip:${clientIp}`, IP_RATE_LIMIT)) {
      return errorResponse(429, "rate_limited");
    }

    const targetUrl = validateTargetUrl(requestUrl.searchParams.get("url"));
    if (!targetUrl) {
      return errorResponse(400, "invalid_url");
    }

    const apiKey = process.env.SCREENSHOT_API_KEY || process.env.VITE_SCREENSHOT_API_KEY;
    if (!apiKey) {
      return errorResponse(503, "screenshot_key_not_configured");
    }

    const upstreamUrl = new URL("https://api.screenshotmachine.com/");
    upstreamUrl.searchParams.set("key", apiKey);
    upstreamUrl.searchParams.set("url", targetUrl.toString());
    upstreamUrl.searchParams.set("dimension", "640x480");
    upstreamUrl.searchParams.set("delay", "3000");
    upstreamUrl.searchParams.set("quality", "100");

    let upstreamResponse;
    try {
      upstreamResponse = await fetch(upstreamUrl, {
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch {
      return errorResponse(502, "screenshot_upstream_unavailable");
    }

    const contentType = upstreamResponse.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!upstreamResponse.ok || !contentType?.startsWith("image/")) {
      return errorResponse(502, "screenshot_upstream_invalid_response");
    }

    return new Response(upstreamResponse.body, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800",
        "CDN-Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
