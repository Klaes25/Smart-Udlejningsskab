import { getDb } from "../../../../../../db/client";
import { bearerToken } from "../../../../../../lib/pi-ingest";
import { rfidResponse } from "../../../../../../lib/rfid-http";
import { stationIdInput } from "../../../../../../lib/rfid-protocol";
import { findRfidStation, pendingRfidJob } from "../../../../../../lib/rfid-station";

export async function GET(request: Request, { params }: RouteContext<"/api/rfid/stations/[stationId]/pending">) {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return rfidResponse(401);
  const path = stationIdInput.safeParse((await params).stationId);
  if (!path.success) return rfidResponse(400);
  try {
    const db = getDb();
    const station = await findRfidStation(db, token);
    if (!station) return rfidResponse(401);
    if (station !== path.data) return rfidResponse(403);
    const job = await pendingRfidJob(db, station);
    return job ? rfidResponse(200, job) : rfidResponse(204);
  } catch {
    return rfidResponse(503);
  }
}
