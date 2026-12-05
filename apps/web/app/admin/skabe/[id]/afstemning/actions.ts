"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "../../../../../db/client";
import { AccessDenied, acceptOrigin } from "../../../../../lib/access";
import { authConfig } from "../../../../../lib/auth";
import { CabinetConflict, reconcileCabinet } from "../../../../../lib/cabinet-control";
import { wireId } from "../../../../../lib/cabinet-control-protocol";
import { currentActor } from "../../../../../lib/session";

const optionalId = z.union([wireId, z.literal("")]);
const formInput = z.object({
  boot_id: wireId, recovery_id: optionalId, session_id: optionalId,
  journal_count: z.coerce.number().int().min(0).max(64), lastEventId: optionalId,
  inventory: z.enum(["present", "absent"]), borrower: z.union([z.uuid(), z.literal("")]),
  checked: z.literal("on"), note: z.string().trim().min(4).max(120),
});
export type ReconciliationFeedback = { error?: string; success?: boolean };

export async function confirmReconciliation(id: string, _previous: ReconciliationFeedback, form: FormData) {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const actor = await currentActor();
    const input = formInput.parse(Object.fromEntries(form));
    await reconcileCabinet(getDb(), actor, z.uuid().parse(id), {
      state: input, present: input.inventory === "present", borrowerId: input.borrower || undefined,
      lastEventId: input.lastEventId, note: input.note,
    });
    revalidatePath(`/admin/skabe/${id}/afstemning`);
    return { success: true };
  } catch (error) {
    return { error: error instanceof AccessDenied ? "Handlingen kræver administratoradgang."
      : error instanceof CabinetConflict ? error.message
      : "Kontrollér felterne og prøv igen." };
  }
}
