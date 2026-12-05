import { stationTokenHash } from "./rfid-protocol.ts";

const privateRfidHeaders = { "Cache-Control": "private, no-store" };
const windowMs = 60_000;
const requestsPerProcess = 1_200;
const requestsPerCredential = 90;
const requestsWithoutCredential = 120;

export function createRfidRateLimit() {
  let resetAt = 0;
  let total = 0;
  let missing = 0;
  const credentials = new Map<string, number>();
  return (token: string | null, now = Date.now()) => {
    if (now >= resetAt) {
      resetAt = now + windowMs;
      total = 0;
      missing = 0;
      credentials.clear();
    }
    const retryAfter = Math.max(1, Math.ceil((resetAt - now) / 1_000));
    if (!token) {
      if (missing >= requestsWithoutCredential) return retryAfter;
      missing++;
      return 0;
    }
    if (total >= requestsPerProcess) return retryAfter;
    const hash = stationTokenHash(token);
    const count = credentials.get(hash) ?? 0;
    if (count >= requestsPerCredential) return retryAfter;
    total++;
    credentials.set(hash, count + 1);
    return 0;
  };
}

const processLimits = globalThis as typeof globalThis & { skabRfidRateLimit?: ReturnType<typeof createRfidRateLimit> };
const retryAfter = processLimits.skabRfidRateLimit ??= createRfidRateLimit();

export function authenticateRfidRequest(request: Request) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null;
  const delay = retryAfter(token);
  if (delay) return new Response(null, { status: 429, headers: { ...privateRfidHeaders, "Retry-After": String(delay) } });
  return token ?? rfidResponse(401);
}

export function rfidResponse(status: number, body?: object) {
  const headers = new Headers(privateRfidHeaders);
  if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="rfid-station"');
  return body ? Response.json(body, { status, headers }) : new Response(null, { status, headers });
}
