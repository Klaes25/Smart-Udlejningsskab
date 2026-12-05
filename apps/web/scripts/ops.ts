import { minPasswordLength } from "../lib/password-policy.ts";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { hashPassword } from "better-auth/crypto";
import { connectDatabase, type Database } from "../db/client.ts";
import { account, cabinet, cabinetControl, equipment, event, rfidJob, rfidStation, user } from "../db/schema.ts";
import { pruneMonitoring } from "../lib/cabinet-monitoring.ts";
import { hashToken } from "../lib/pi-ingest.ts";
import { stationIdInput, stationTokenHash, storedJobIdInput } from "../lib/rfid-protocol.ts";
import { lockRfidAccounts } from "../lib/rfid-station.ts";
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

export async function issueStationToken(db: Database, input: unknown, mode: "issue" | "rotate" = "issue") {
  const id = stationIdInput.parse(input);
  const token = randomBytes(32).toString("base64url");
  const tokenHash = stationTokenHash(token);
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const [existing] = await tx.select({ tokenHash: rfidStation.tokenHash }).from(rfidStation).where(eq(rfidStation.id, id));
    if (mode === "rotate" && !existing?.tokenHash) throw new Error("Stationen har intet aktivt token");
    if (mode === "issue" && existing?.tokenHash) throw new Error("Stationen har allerede et token");
    const [{ auditId }] = await tx.insert(rfidStation).values({ id, tokenHash })
      .onConflictDoUpdate({ target: rfidStation.id, set: { tokenHash } }).returning({ auditId: rfidStation.auditId });
    await tx.insert(event).values({
      type: "rfid_station_token", objectId: auditId,
      description: `Stationstoken ${mode === "issue" ? "udstedt" : "roteret"} (${id})`,
    });
  });
  return token;
}

export async function revokeStationToken(db: Database, input: unknown) {
  const id = stationIdInput.parse(input);
  await db.transaction(async (tx) => {
    await lockRfidAccounts(tx);
    const [row] = await tx.update(rfidStation).set({ tokenHash: null }).where(eq(rfidStation.id, id))
      .returning({ auditId: rfidStation.auditId });
    if (!row) throw new Error("Stationen findes ikke");
    await tx.update(rfidJob).set({ state: sql`case when expires_at > clock_timestamp()
      then 'cancelled'::rfid_job_state else 'expired'::rfid_job_state end` })
      .where(and(eq(rfidJob.stationId, id), eq(rfidJob.state, "pending")));
    await tx.insert(event).values({
      type: "rfid_station_token", objectId: row.auditId, description: `Stationstoken spærret (${id})`,
    });
  });
}

async function verifyMigrationHistory(db: Database, migrationsFolder: string) {
  const available = readMigrationFiles({ migrationsFolder });
  const [ledger] = await db.execute<{ present: boolean }>(
    sql`select to_regclass('drizzle.__drizzle_migrations') is not null as present`);
  if (!ledger.present) return;

  const applied = await db.execute<{ createdAt: string; hash: string }>(sql`
    select created_at::text as "createdAt", hash
    from drizzle.__drizzle_migrations order by created_at, id
  `);
  if (applied.some((entry, i) => entry.createdAt !== String(available[i]?.folderMillis)
      || entry.hash !== available[i]?.hash)) {
    throw new MigrationHistoryConflict();
  }
}

class MigrationHistoryConflict extends Error {}

async function operate() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL mangler");
  const { db, close } = connectDatabase(url);
  try {
    if (process.argv[2] === "migrate" || process.argv[2] === "verify-migrations") {
      const migrationsFolder = process.env.MIGRATIONS_FOLDER ?? "./drizzle";
      await verifyMigrationHistory(db, migrationsFolder);
      if (process.argv[2] === "migrate") {
        await migrate(db, { migrationsFolder });
        console.log("Migrationer gennemført.");
      } else {
        console.log("Migrationshistorikken matcher.");
      }
    } else if (process.argv[2] === "cabinet-assignment") {
      const [, , , rawSlug, rawEquipment, cameraLabel] = process.argv;
      const { slug } = cabinetTokenInput.pick({ slug: true }).parse({ slug: rawSlug });
      const equipmentId = storedJobIdInput.parse(rawEquipment);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(cameraLabel ?? "") || cameraLabel === "tom") {
        throw new Error("Ugyldig kameraklasse");
      }
      await db.transaction(async (tx) => {
        const [target] = await tx.select({ id: cabinet.id }).from(cabinet).where(eq(cabinet.slug, slug));
        const [item] = await tx.select({ id: equipment.id }).from(equipment).where(eq(equipment.id, equipmentId));
        if (!target || !item) throw new Error("Skab eller udstyr findes ikke");
        await tx.insert(cabinetControl).values({ cabinetId: target.id }).onConflictDoNothing();
        const [current] = await tx.select().from(cabinetControl).where(eq(cabinetControl.cabinetId, target.id)).for("update");
        if (current.equipmentId === equipmentId && current.cameraLabel === cameraLabel) return;
        if (current.equipmentId) throw new Error("Skabet har allerede en udstyrstilknytning");
        await tx.update(cabinetControl).set({ equipmentId, cameraLabel }).where(eq(cabinetControl.cabinetId, target.id));
        await tx.insert(event).values({ type: "cabinet_access", objectId: target.id,
          description: `Udstyr knyttet til skab (${equipmentId})` });
      });
      console.log("Skabets udstyrstilknytning er gemt.");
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
    } else if (process.argv[2] === "rfid-station-token") {
      process.stdout.write(await issueStationToken(db, process.argv[3]) + "\n");
    } else if (process.argv[2] === "rfid-station-rotate") {
      process.stdout.write(await issueStationToken(db, process.argv[3], "rotate") + "\n");
    } else if (process.argv[2] === "rfid-station-revoke") {
      await revokeStationToken(db, process.argv[3]);
      console.log("RFID-stationens token er spærret.");
    } else {
      throw new Error("Ukendt databasekommando");
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && /(?:^|\/)(?:ops\.mjs|ops\.ts)$/.test(process.argv[1])) {
  operate().catch((error: unknown) => {
    if (error instanceof MigrationHistoryConflict) {
      console.error("Databasens migrationshistorik afviger. Kontrollér migrationslinjen før udrulning.");
      process.exitCode = 1;
      return;
    }
    console.error(`Databasekommandoen mislykkedes. Kontrollér forbindelse, migrationsstatus og input. Oprettelse kræver en ny administrator og mindst ${minPasswordLength} tegn i adgangskoden. Skabsnavne må kun have a-z, 0-9 og _.`);
    process.exitCode = 1;
  });
}
