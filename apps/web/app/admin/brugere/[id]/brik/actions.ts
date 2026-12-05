"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "../../../../../db/client";
import { AccessDenied, acceptOrigin, authorizeAdmin } from "../../../../../lib/access";
import { authConfig } from "../../../../../lib/auth";
import { rfidUidKey, stationIdInput, storedJobIdInput } from "../../../../../lib/rfid-protocol";
import { cancelRfidJob, RfidConflict, setRfidTagState, startRfidJob, testRfidTag } from "../../../../../lib/rfid-station";
import { currentActor } from "../../../../../lib/session";

const rfidIntent = z.enum(["start", "cancel", "quarantined", "revoked", "reactivate", "release"]);
type RfidIntent = z.infer<typeof rfidIntent>;
export type RfidActionState = { error?: string };

export async function manageRfid(
  rawId: string, rawIntent: RfidIntent, _state: RfidActionState, form: FormData,
): Promise<RfidActionState> {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const admin = authorizeAdmin(await currentActor());
    const id = storedJobIdInput.parse(rawId);
    const intent = rfidIntent.parse(rawIntent);
    const db = getDb();
    if (intent === "start") {
      const station = stationIdInput.parse(form.get("station"));
      let key: string;
      try {
        key = rfidUidKey();
      } catch {
        return { error: "RFID-registrering er endnu ikke konfigureret." };
      }
      await startRfidJob(db, admin, id, station, key);
    } else if (intent === "cancel") {
      await cancelRfidJob(db, admin, id, storedJobIdInput.parse(form.get("job")));
    } else if (intent === "reactivate" || intent === "release") {
      await testRfidTag(db, admin, id, storedJobIdInput.parse(form.get("tag")), intent);
    } else {
      await setRfidTagState(db, admin, id, storedJobIdInput.parse(form.get("tag")), intent);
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
