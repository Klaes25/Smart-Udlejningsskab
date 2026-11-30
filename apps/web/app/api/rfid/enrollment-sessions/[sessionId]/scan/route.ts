import { getDb } from "../../../../../../db/client";
import { boundedBody, isJsonRequest, parseJson } from "../../../../../../lib/body";
import { bearerToken } from "../../../../../../lib/pi-ingest";
import { rfidResponse } from "../../../../../../lib/rfid-http";
import { jobIdInput, rfidUidKey, stationScanInput } from "../../../../../../lib/rfid-protocol";
import { receiveRfidScan } from "../../../../../../lib/rfid-station";

export async function POST(request: Request, { params }: RouteContext<"/api/rfid/enrollment-sessions/[sessionId]/scan">) {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return rfidResponse(401);
  const path = jobIdInput.safeParse((await params).sessionId);
  if (!path.success) return rfidResponse(400);
  if (!isJsonRequest(request)) return rfidResponse(415);
  let scan;
  try {
    const bytes = await boundedBody(request, 1024);
    if (!bytes) return rfidResponse(413);
    scan = stationScanInput.safeParse(parseJson(bytes));
  } catch {
    return rfidResponse(400);
  }
  if (!scan.success || scan.data.session_id !== path.data || request.headers.get("idempotency-key") !== scan.data.scan_id) {
    return rfidResponse(400);
  }
  try {
    const result = await receiveRfidScan(getDb(), token, scan.data, rfidUidKey());
    return rfidResponse(result.status, "body" in result ? result.body : undefined);
  } catch {
    return rfidResponse(503);
  }
}
