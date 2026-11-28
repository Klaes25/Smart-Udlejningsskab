import { z } from "zod";
import { minPasswordLength } from "./password-policy.ts";

const newPassword = z.string().min(minPasswordLength, `Adgangskoden skal have mindst ${minPasswordLength} tegn.`).max(128);

export const equipmentInput = z.object({
  name: z.string().trim().min(1, "Angiv et navn.").max(120, "Navnet må højst være 120 tegn."),
  description: z.string().trim().max(2000, "Beskrivelsen må højst være 2.000 tegn."),
  category: z.string().trim().min(1, "Angiv en kategori.").max(80, "Kategorien må højst være 80 tegn."),
  serialNumber: z.string().trim().max(120, "Serienummeret må højst være 120 tegn.").transform((s) => s || null),
  status: z.enum(["available", "maintenance"], "Vælg en gyldig status."),
});

export const idInput = z.uuid();

export const equipmentFilter = z.object({
  q: z.string().trim().max(120).optional().catch(undefined),
  status: z.enum(["available", "on-loan", "maintenance", "archived"]).optional().catch(undefined),
});

export const loginInput = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) });
export const newAdminInput = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.email().max(254).transform((email) => email.toLowerCase()),
  password: newPassword,
});

export const userInput = z.strictObject({
  name: z.string().trim().min(1, "Angiv et navn.").max(120, "Navnet må højst være 120 tegn."),
  email: z.string().trim().toLowerCase().pipe(z.email("Angiv en gyldig e-mail.").max(254)),
});

export const newBorrowerInput = userInput.extend({
  password: newPassword,
});

export const userSearch = z.string().trim().max(254).optional().catch(undefined);

export const cabinetTokenInput = z.strictObject({
  slug: z.string().regex(/^[a-z0-9_]{1,32}$/, "Skabsnavnet må kun have a-z, 0-9 og _ (højst 32 tegn)."),
  name: z.string().trim().min(1).max(120).optional(),
});
