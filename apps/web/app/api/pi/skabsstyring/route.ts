import { getDb } from "../../../../db/client";
import { boundedBody, isJsonRequest, parseJson } from "../../../../lib/body";
import { CabinetConflict, CabinetScopeError, cabinetControlRequest } from "../../../../lib/cabinet-control";
import { cabinetCommand } from "../../../../lib/cabinet-control-protocol";
import { bearerToken, findCabinetByToken } from "../../../../lib/pi-ingest";
import { perMinute } from "../../../../lib/request-limit";

const headers = { "Cache-Control": "private, no-store" };
const allowed = perMinute(240);
const empty = (status: number) => new Response(null, { status, headers });

export async function POST(request: Request) {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return empty(401);
  try {
    const db = getDb();
    const owner = await findCabinetByToken(db, token);
    if (!owner) return empty(401);
    if (!allowed(owner.id)) return empty(429);
    if (!isJsonRequest(request)) return empty(415);
    const body = await boundedBody(request, 4096);
    if (!body) return empty(413);
    let value: unknown;
    try { value = parseJson(body); } catch { return empty(400); }
    const parsed = cabinetCommand.safeParse(value);
    if (!parsed.success) return empty(400);
    return Response.json(await cabinetControlRequest(db, owner, parsed.data), { headers });
  } catch (error) {
    return empty(error instanceof CabinetScopeError ? 403 : error instanceof CabinetConflict ? 409 : 503);
  }
}
