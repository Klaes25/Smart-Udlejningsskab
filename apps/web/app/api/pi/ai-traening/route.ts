import { z } from "zod";
import { getDb } from "../../../../db/client";
import { boundedBody, isJsonRequest, parseJson } from "../../../../lib/body";
import { bearerToken, findCabinetByToken } from "../../../../lib/pi-ingest";
import { perMinute } from "../../../../lib/request-limit";
import { nextTrainingJob, receiveTrainingPhoto, TrainingConflict, trainingEnabled, TrainingNotFound } from "../../../../lib/training";
import { photoLimit, uuidSchema } from "../../../../lib/training-data";

const headers = { "Cache-Control": "private, no-store" };
const allowed = perMinute(70);
const empty = (status: number) => new Response(null, { status, headers });
const errorPayload = z.strictObject({ error: z.enum(["camera", "busy"]) });
const timestamp = z.iso.datetime({ offset: true });

async function handle(request: Request, upload: boolean) {
  if (!trainingEnabled()) return empty(404);
  const token = bearerToken(request.headers.get("authorization"));
  if (!token) return empty(401);
  try {
    const db = getDb();
    const owner = await findCabinetByToken(db, token);
    if (!owner) return empty(401);
    if (!allowed(owner.id)) return empty(429);
    if (!upload) {
      const job = await nextTrainingJob(db, owner.id);
      return job ? Response.json(job, { headers }) : empty(204);
    }
    const id = uuidSchema.safeParse(new URL(request.url).searchParams.get("id"));
    if (!id.success) return empty(400);
    if (isJsonRequest(request)) {
      const body = await boundedBody(request, 128);
      if (!body) return empty(413);
      let value: unknown;
      try { value = parseJson(body); } catch { return empty(400); }
      const result = errorPayload.safeParse(value);
      if (!result.success) return empty(400);
      await receiveTrainingPhoto(db, owner.id, id.data, result.data);
    } else {
      if (request.headers.get("content-type") !== "image/jpeg") return empty(415);
      const time = timestamp.safeParse(request.headers.get("x-captured-at"));
      if (!time.success) return empty(400);
      const bytes = await boundedBody(request, photoLimit);
      if (!bytes) return empty(413);
      const result = await receiveTrainingPhoto(db, owner.id, id.data, { bytes, capturedAt: new Date(time.data) });
      if (result === "invalid") return empty(422);
      if (result === "storage") return empty(507);
    }
    return empty(204);
  } catch (error) {
    return empty(error instanceof TrainingNotFound ? 404 : error instanceof TrainingConflict ? 409 : 503);
  }
}
export const GET = (request: Request) => handle(request, false);
export const POST = (request: Request) => handle(request, true);
