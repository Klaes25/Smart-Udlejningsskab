import { minPasswordLength } from "../lib/password-policy.ts";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { hashPassword } from "better-auth/crypto";
import { connectDatabase, type Database } from "../db/client.ts";
import { account, cabinet, user } from "../db/schema.ts";
import { pruneMonitoring } from "../lib/cabinet-monitoring.ts";
import { hashToken } from "../lib/pi-ingest.ts";
import { cabinetTokenInput, newAdminInput } from "../lib/validation.ts";

export async function createFirstAdmin(db: Database, raw: unknown) {
  const input = newAdminInput.parse(raw);
  const password = await hashPassword(input.password);
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(180309471)`);
    const [existing] = await tx.select({ id: user.id }).from(user).where(eq(user.role, "admin")).limit(1);
    if (existing) throw new Error("Der findes allerede en administrator");
    const [existingEmail] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.email, input.email), eq(user.role, "borrower"))).limit(1);
    if (existingEmail) throw new Error("E-mailen tilhører en eksisterende bruger");
    const [identity] = await tx.insert(user)
      .values({ name: input.name, email: input.email, role: "admin" }).returning({ id: user.id });
    await tx.insert(account).values({ userId: identity.id, accountId: identity.id, providerId: "credential", password });
  });
}

/** Opret skabet, hvis det mangler, og udsted et nyt Pi-token. Et tidligere token virker ikke længere. */
export async function issueCabinetToken(db: Database, raw: unknown): Promise<string> {
  const input = cabinetTokenInput.parse(raw);
  const token = randomBytes(32).toString("base64url");
  const ingestTokenHash = hashToken(token);
  await db.insert(cabinet).values({ name: input.name ?? input.slug, slug: input.slug, ingestTokenHash })
    .onConflictDoUpdate({ target: cabinet.slug, set: { ingestTokenHash } });
  return token;
}

/** Spær skabets Pi-token med det samme. */
export async function revokeCabinetToken(db: Database, raw: unknown) {
  const { slug } = cabinetTokenInput.pick({ slug: true }).parse(raw);
  const revoked = await db.update(cabinet).set({ ingestTokenHash: null }).where(eq(cabinet.slug, slug)).returning({ id: cabinet.id });
  if (!revoked.length) throw new Error("Skabet findes ikke");
}

async function operate() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL mangler");
  const { db, close } = connectDatabase(url);
  try {
    if (process.argv[2] === "migrate") {
      await migrate(db, { migrationsFolder: process.env.MIGRATIONS_FOLDER ?? "./drizzle" });
      console.log("Migrationer gennemført.");
    } else if (process.argv[2] === "prune-monitoring") {
      let total = 0;
      let removed: number;
      do {
        removed = await pruneMonitoring(db);
        total += removed;
      } while (removed === 10_000);
      console.log(`Slettede telemetriobservationer: ${total}`);
    } else if (process.argv[2] === "create-admin") {
      const [, , , email, name] = process.argv;
      let password = "";
      for await (const chunk of process.stdin.setEncoding("utf8")) {
        password += chunk;
        if (password.length > 130) throw new Error("Adgangskoden er for lang");
      }
      await createFirstAdmin(db, { email, name, password: password.replace(/\r?\n$/, "") });
      console.log("Administratoren er oprettet.");
    } else if (process.argv[2] === "cabinet-token") {
      const [, , , slug, name] = process.argv;
      // Tokenet vises kun her. Det gemmes som SHA-256 og kan ikke hentes igen.
      process.stdout.write(await issueCabinetToken(db, { slug, name }) + "\n");
    } else if (process.argv[2] === "cabinet-revoke") {
      await revokeCabinetToken(db, { slug: process.argv[3] });
      console.log("Skabets token er spærret.");
    } else {
      throw new Error("Ukendt databasekommando");
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && /(?:^|\/)(?:ops\.mjs|ops\.ts)$/.test(process.argv[1])) {
  operate().catch(() => {
    console.error(`Databasekommandoen mislykkedes. Kontrollér forbindelse, migrationsstatus og input. Oprettelse kræver en ny administrator og mindst ${minPasswordLength} tegn i adgangskoden. Skabsnavne må kun have a-z, 0-9 og _.`);
    process.exitCode = 1;
  });
}
