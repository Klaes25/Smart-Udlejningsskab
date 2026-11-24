import { minPasswordLength } from "../lib/password-policy.ts";
import { and, eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { hashPassword } from "better-auth/crypto";
import { connectDatabase, type Database } from "../db/client.ts";
import { account, user } from "../db/schema.ts";
import { newAdminInput } from "../lib/validation.ts";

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

async function operate() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL mangler");
  const { db, close } = connectDatabase(url);
  try {
    if (process.argv[2] === "migrate") {
      await migrate(db, { migrationsFolder: process.env.MIGRATIONS_FOLDER ?? "./drizzle" });
      console.log("Migrationer gennemført.");
    } else if (process.argv[2] === "create-admin") {
      const [, , , email, name] = process.argv;
      let password = "";
      for await (const chunk of process.stdin.setEncoding("utf8")) {
        password += chunk;
        if (password.length > 130) throw new Error("Adgangskoden er for lang");
      }
      await createFirstAdmin(db, { email, name, password: password.replace(/\r?\n$/, "") });
      console.log("Administratoren er oprettet.");
    } else {
      throw new Error("Ukendt databasekommando");
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && /(?:^|\/)(?:ops\.mjs|ops\.ts)$/.test(process.argv[1])) {
  operate().catch(() => {
    console.error(`Databasekommandoen mislykkedes. Kontrollér forbindelse, migrationsstatus og input. Oprettelse kræver en ny administrator og mindst ${minPasswordLength} tegn i adgangskoden.`);
    process.exitCode = 1;
  });
}
