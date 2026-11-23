import { authConfig, getAuth } from "../../../../lib/auth";
import { acceptOrigin } from "../../../../lib/access";
import { loginInput } from "../../../../lib/validation";

const privateHeaders = { "Cache-Control": "private, no-store" };
const empty = (status: number) => new Response(null, { status, headers: privateHeaders });

async function boundedBody(request: Request, limit: number) {
  if (Number(request.headers.get("content-length")) > limit) return null;
  const bytes = new Uint8Array(limit);
  const reader = request.body?.getReader();
  if (!reader) return bytes.subarray(0, 0);
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, size);
      if (size + value.length > limit) {
        void reader.cancel().catch(() => {});
        return null;
      }
      bytes.set(value, size);
      size += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function loginBody(bytes: Uint8Array): string | null {
  try {
    const parsed = loginInput.strict().safeParse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
    return parsed.success ? JSON.stringify(parsed.data) : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const path = new URL(request.url).pathname;
  const login = path === "/api/auth/sign-in/email";
  if (!login && path !== "/api/auth/sign-out") return empty(404);
  try {
    const { baseURL } = authConfig();
    if (!acceptOrigin(request.headers.get("origin"), baseURL)) return empty(403);
    if (login && request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return empty(400);
    const bytes = await boundedBody(request, login ? 4096 : 0);
    if (!bytes) return empty(400);
    const body = login ? loginBody(bytes) : null;
    if (login && !body) return empty(400);
    const headers = new Headers({ origin: baseURL });
    if (login) headers.set("Content-Type", "application/json");
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    const response = await getAuth().handler(new Request(baseURL + path, { method: "POST", headers, body }));
    const outgoing = new Headers(privateHeaders);
    for (const value of response.headers.getSetCookie()) outgoing.append("Set-Cookie", value);
    for (const key of ["retry-after", "x-retry-after"]) {
      const value = response.headers.get(key);
      if (value) outgoing.set(key, value);
    }
    return new Response(null, { status: response.ok ? 204 : response.status, headers: outgoing });
  } catch {
    return empty(503);
  }
}
