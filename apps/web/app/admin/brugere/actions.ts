"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "../../../db/client";
import { AccessDenied, acceptOrigin, authorizeAdmin } from "../../../lib/access";
import { authConfig } from "../../../lib/auth";
import { currentActor } from "../../../lib/session";
import { changeUser, UserConflict } from "../../../lib/users";

export interface UserActionState {
  error?: string;
  success?: string;
  createdUserId?: string;
}

const targetInput = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("create") }),
  z.strictObject({ kind: z.enum(["update", "activate", "deactivate"]), id: z.uuid() }),
]);

export async function saveUser(
  rawTarget: z.input<typeof targetInput>,
  _state: UserActionState,
  form: FormData,
): Promise<UserActionState> {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const actor = authorizeAdmin(await currentActor());
    const target = targetInput.parse(rawTarget);
    const profile = { name: form.get("name"), email: form.get("email") };
    const change = target.kind === "create"
      ? { ...target, input: { ...profile, password: form.get("password") } }
      : target.kind === "update" ? { kind: "update" as const, id: target.id, input: profile }
      : { kind: target.kind, id: target.id };
    const id = await changeUser(getDb(), actor, change);
    revalidatePath("/admin");
    revalidatePath("/admin/brugere");
    revalidatePath(`/admin/brugere/${id}`);
    const messages = {
      create: "Lånerkontoen er oprettet.",
      update: "Brugeroplysningerne er gemt.",
      activate: "Kontoen er aktiveret.",
      deactivate: "Kontoen er deaktiveret, og dens sessioner er afsluttet.",
    };
    return { success: messages[target.kind], ...(target.kind === "create" ? { createdUserId: id } : {}) };
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Handlingen kræver administratoradgang fra dette dashboard." };
    if (error instanceof UserConflict) return { error: error.message };
    if (error instanceof z.ZodError) return { error: error.issues[0]?.message ?? "Kontrollér felterne." };
    return { error: "Ændringen kunne ikke gemmes. Prøv igen om lidt." };
  }
}
