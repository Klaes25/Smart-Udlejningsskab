"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../db/client";
import { acceptOrigin, authorizeAdmin, AccessDenied } from "../../../lib/access";
import { authConfig } from "../../../lib/auth";
import { changeEquipment, EquipmentConflict } from "../../../lib/data";
import { currentActor } from "../../../lib/session";

export interface EquipmentActionState { error?: string }

export async function saveEquipment(
  target: { kind: "create" } | { kind: "update" | "archive"; id: string },
  _state: EquipmentActionState,
  form: FormData,
): Promise<EquipmentActionState> {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const actor = authorizeAdmin(await currentActor());
    target = z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("create") }),
      z.strictObject({ kind: z.enum(["update", "archive"]), id: z.uuid() }),
    ]).parse(target);
    const input = Object.fromEntries(
      ["name", "description", "category", "serialNumber", "status"].map((key) => [key, form.get(key)]),
    );
    const change = target.kind === "create" ? { kind: "create" as const, input }
      : target.kind === "archive" ? { kind: "archive" as const, id: target.id }
      : { kind: "update" as const, id: target.id, input };
    await changeEquipment(getDb(), actor, change);
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Handlingen kræver administratoradgang. Log ind og prøv igen." };
    if (error instanceof EquipmentConflict) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues[0]?.message ?? "Kontrollér felterne." };
    const cause = error instanceof Error ? error.cause : null;
    if (cause && typeof cause === "object" && "code" in cause && cause.code === "23505") {
      return { error: "Serienummeret er allerede registreret." };
    }
    return { error: "Ændringen kunne ikke gemmes. Prøv igen om lidt." };
  }
  revalidatePath("/admin");
  revalidatePath("/bruger");
  redirect(target.kind === "archive" ? "/admin/udstyr?status=archived" : "/admin/udstyr");
}
