import { getDb } from "../../../../db/client";
import { boundedBody, isJsonRequest, parseJson } from "../../../../lib/body";
import { perMinute } from "../../../../lib/request-limit";
import { bearerToken, findCabinetByToken, maxBodyBytes, receiveObservations } from "../../../../lib/pi-ingest";

// Modtager observationer fra Pi-tjenesten. Format og fejlsvar: services/local-api/README.md.
// Alle svar uden 200 får Pi'en til at beholde hændelserne og prøve igen senere.
const privateHeaders = { "Cache-Control": "private, no-store" };
const allowed = perMinute(240);
const empty = (status: number, extra: Record<string, string> = {}) =>
  new Response(null, { status, headers: { ...privateHeaders, ...extra } });
const unauthorized = () => empty(401, { "WWW-Authenticate": 'Bearer realm="pi"' });

export async function POST(request: Request) {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return unauthorized();
  try {
    const db = getDb();
    const owner = await findCabinetByToken(db, token);
    if (!owner) return unauthorized();
    if (!allowed(owner.id)) return empty(429, { "Retry-After": "60" });
    if (!isJsonRequest(request)) return empty(415);
    const bytes = await boundedBody(request, maxBodyBytes);
    if (!bytes) return empty(413);
    let body: unknown;
    try {
      body = parseJson(bytes);
    } catch {
      return empty(400);
    }
    const result = await receiveObservations(db, owner, body);
    if (result.kind === "invalid") return empty(400);
    if (result.kind === "wrong-cabinet") return empty(403);
    return Response.json(result.receipt, { headers: privateHeaders });
  } catch {
    return empty(503);
  }
}
