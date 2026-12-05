"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getDb } from "../../db/client";
import { acceptOrigin, AccessDenied, authorizeAdmin } from "../../lib/access";
import { authConfig } from "../../lib/auth";
import { changeClimateLimits } from "../../lib/cabinet-climate";
import { currentActor } from "../../lib/session";
import type { ClimateLimits } from "../../lib/climate";

export interface ClimateActionState { error?: string; saved?: ClimateLimits }

const number = z.string().regex(/^-?\d+(?:[.,]\d+)?$/, "Indtast et tal i alle fire felter.")
  .transform((value) => Number(value.replace(",", ".")));
const formLimits = z.object({ tempWarning: number, tempCritical: number, humidityWarning: number, humidityCritical: number });

export async function saveCabinetLimits(id: string, _state: ClimateActionState, form: FormData): Promise<ClimateActionState> {
  try {
    if (!acceptOrigin((await headers()).get("origin"), authConfig().baseURL)) throw new AccessDenied();
    const actor = authorizeAdmin(await currentActor());
    const limits = formLimits.parse(Object.fromEntries(form));
    return { saved: await changeClimateLimits(getDb(), actor, id, limits) };
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Handlingen kræver administratoradgang." };
    if (error instanceof z.ZodError) return { error: error.issues[0]?.message ?? "Kontrollér felterne." };
    return { error: "Grænseværdierne kunne ikke gemmes. Prøv igen om lidt." };
  }
}
