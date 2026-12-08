import { getDb } from "../../../../db/client";
import { acceptOrigin } from "../../../../lib/access";
import { authConfig } from "../../../../lib/auth";
import { boundedBody, isJsonRequest, parseJson } from "../../../../lib/body";
import { perMinute } from "../../../../lib/request-limit";
import { currentActor } from "../../../../lib/session";
import { changeTraining, datasetRows, getTrainingImage, trainingEnabled, trainingOverview, TrainingConflict, TrainingNotFound } from "../../../../lib/training";
import { adminTrainingAction, DatasetNotReady, exportDataset, uuidSchema } from "../../../../lib/training-data";

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const reads = perMinute(90);
const writes = perMinute(40);
const exportRate = perMinute(2);
let exporting = false;
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

function failure(error: unknown) {
  if (error instanceof TrainingNotFound) return fail(404, "Optagelse eller session findes ikke.");
  if (error instanceof TrainingConflict || error instanceof DatasetNotReady) return fail(409, error.message);
  return fail(503, "AI-træning kunne ikke svare. Prøv igen.");
}

export async function GET(request: Request) {
  if (!trainingEnabled()) return fail(404, "AI-træning er ikke aktiveret.");
  try {
    const actor = await currentActor();
    if (actor?.role !== "admin") return fail(403, "Administratoradgang kræves.");
    if (!reads(actor.id)) return fail(429, "Vent lidt før næste forespørgsel.");
    const query = new URL(request.url).searchParams;
    const db = getDb();
    if (query.has("photo")) {
      const id = uuidSchema.safeParse(query.get("photo"));
      const image = id.success ? await getTrainingImage(db, id.data) : null;
      return image ? new Response(new Uint8Array(image), {
        headers: { ...headers, "Content-Type": "image/jpeg", "Content-Security-Policy": "default-src 'none'; sandbox" },
      }) : fail(404, "Billedet findes ikke.");
    }
    const cabinet = uuidSchema.safeParse(query.get("cabinet"));
    if (!cabinet.success) return fail(400, "Vælg et skab.");
    const exportType = query.get("export");
    if (exportType === "1" || exportType === "raw") {
      const mode = exportType === "raw" ? "raw" : "split";
      if (exporting || !exportRate(actor.id)) return fail(429, "Vent lidt før næste eksport.");
      exporting = true;
      try {
        const zipped = exportDataset(cabinet.data, await datasetRows(db, cabinet.data, mode), mode);
        return new Response(new Uint8Array(zipped), { headers: {
          ...headers, "Content-Type": "application/zip", "Content-Disposition": mode === "raw" ? 'attachment; filename="udlaansskab-billeder.zip"'
            : 'attachment; filename="udlaansskab-dataset.zip"',
        } });
      } finally {
        exporting = false;
      }
    }
    return Response.json(await trainingOverview(db, cabinet.data), { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  if (!trainingEnabled()) return fail(404, "AI-træning er ikke aktiveret.");
  try {
    const actor = await currentActor();
    if (actor?.role !== "admin" || !acceptOrigin(request.headers.get("origin"), authConfig().baseURL)) {
      return fail(403, "Forespørgslen kræver administratoradgang fra dashboardet.");
    }
    if (!writes(actor.id)) return fail(429, "Vent lidt før næste handling.");
    if (!isJsonRequest(request)) return fail(415, "Ugyldigt indholdsformat.");
    const bytes = await boundedBody(request, 2048);
    if (!bytes) return fail(413, "Forespørgslen er for stor.");
    let data: unknown;
    try { data = parseJson(bytes); }
    catch { return fail(400, "Ugyldig forespørgsel."); }
    const input = adminTrainingAction.safeParse(data);
    if (!input.success) return fail(400, "Kontrollér felterne. Brug a–z, tal, bindestreg eller understregning til AI-klassen.");
    return Response.json(await changeTraining(getDb(), actor.id, input.data), { headers });
  } catch (error) {
    return failure(error);
  }
}
