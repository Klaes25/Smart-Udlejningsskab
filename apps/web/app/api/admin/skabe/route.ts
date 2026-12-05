import { z } from "zod";
import { getDb } from "../../../../db/client";
import { cabinetClimateHistory, cabinetExists, monitorCabinets } from "../../../../lib/cabinet-monitoring";
import { periods, type Period } from "../../../../lib/climate";
import { perMinute } from "../../../../lib/request-limit";
import { currentActor } from "../../../../lib/session";

const headers = { "Cache-Control": "private, no-store" };
const allowed = perMinute(90);
const query = z.strictObject({ skab: z.uuid(), periode: z.enum(Object.keys(periods) as Period[]) });
const empty = (status: number) => new Response(null, { status, headers });

export async function GET(request: Request) {
  try {
    const actor = await currentActor();
    if (!actor) return empty(401);
    if (actor.role !== "admin") return empty(403);
    if (!allowed(actor.id)) return new Response(null, { status: 429, headers: { ...headers, "Retry-After": "60" } });
    const params = new URL(request.url).searchParams;
    if (!params.size) return Response.json(await monitorCabinets(getDb()), { headers });
    const parsed = query.safeParse(Object.fromEntries(params));
    if (params.size !== 2 || !parsed.success) return empty(400);
    const db = getDb();
    if (!await cabinetExists(db, parsed.data.skab)) return empty(404);
    return Response.json(await cabinetClimateHistory(db, parsed.data.skab, parsed.data.periode), { headers });
  } catch {
    return empty(503);
  }
}
