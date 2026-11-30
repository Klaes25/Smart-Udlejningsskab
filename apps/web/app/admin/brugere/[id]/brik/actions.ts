"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "../../../../../db/client";
import { AccessDenied, acceptOrigin, authorizeAdmin } from "../../../../../lib/access";
import { authConfig } from "../../../../../lib/auth";
import { jobIdInput, rfidUidKey, stationIdInput } from "../../../../../lib/rfid-protocol";
import { cancelRfidJob, RfidConflict, setRfidTagState, startRfidJob } from "../../../../../lib/rfid-station";
import { currentActor } from "../../../../../lib/session";

type RfidIntent = "start" | "cancel" | "active" | "quarantined" | "revoked";
export type RfidActionState = { error?: string };

export async function manageRfid(
  rawId: string, rawIntent: RfidIntent, _state: RfidActionState, form: FormData,
): Promise<RfidActionState> {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const admin = authorizeAdmin(await currentActor());
    const id = jobIdInput.parse(rawId);
    const intent = z.enum(["start", "cancel", "active", "quarantined", "revoked"]).parse(rawIntent);
    const db = getDb();
    if (intent === "start") {
      try { rfidUidKey(); } catch { return { error: "RFID-registrering er endnu ikke konfigureret." }; }
      await startRfidJob(db, admin, id, stationIdInput.parse(form.get("station")));
    } else if (intent === "cancel") {
      await cancelRfidJob(db, admin, id, jobIdInput.parse(form.get("job")));
    } else {
      await setRfidTagState(db, admin, id, jobIdInput.parse(form.get("tag")), intent);
    }
    revalidatePath(`/admin/brugere/${id}/brik`);
    return {};
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Handlingen kræver administratoradgang." };
    if (error instanceof RfidConflict) return { error: error.message };
    if (error instanceof z.ZodError) return { error: "Kontrollér den valgte station eller brik." };
    return { error: "Handlingen kunne ikke gennemføres. Prøv igen." };
  }
}
