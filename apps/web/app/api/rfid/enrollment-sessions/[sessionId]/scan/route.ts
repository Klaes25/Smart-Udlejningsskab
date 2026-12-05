import { getDb } from "../../../../../../db/client";
import { boundedBody, isJsonRequest, parseJson } from "../../../../../../lib/body";
import { authenticateRfidRequest, rfidResponse } from "../../../../../../lib/rfid-http";
import { sessionIdInput, stationScanInput } from "../../../../../../lib/rfid-protocol";
import { receiveRfidScan } from "../../../../../../lib/rfid-station";

export async function POST(request: Request, { params }: RouteContext<"/api/rfid/enrollment-sessions/[sessionId]/scan">) {
  const token = authenticateRfidRequest(request);
  if (typeof token !== "string") return token;
  const path = sessionIdInput.safeParse((await params).sessionId);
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
    const result = await receiveRfidScan(getDb(), token, scan.data);
    return rfidResponse(result.status, "body" in result ? result.body : undefined);
  } catch {
    return rfidResponse(503);
  }
}
