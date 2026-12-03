import { getDb } from "../../../../../../db/client";
import { authenticateRfidRequest, rfidResponse } from "../../../../../../lib/rfid-http";
import { stationIdInput } from "../../../../../../lib/rfid-protocol";
import { pollRfidJob } from "../../../../../../lib/rfid-station";

export async function GET(request: Request, { params }: RouteContext<"/api/rfid/stations/[stationId]/pending">) {
  const token = authenticateRfidRequest(request);
  if (typeof token !== "string") return token;
  const path = stationIdInput.safeParse((await params).stationId);
  if (!path.success) return rfidResponse(400);
  try {
    const result = await pollRfidJob(getDb(), token, path.data);
    return rfidResponse(result.status, "body" in result ? result.body : undefined);
  } catch {
    return rfidResponse(503);
  }
}
