import { hashPassword } from "better-auth/crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import { event, rfidJob, session, user } from "../db/schema.ts";
import type { Database } from "../db/client.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import { idInput, newBorrowerInput, userInput } from "./validation.ts";

export class UserConflict extends Error {}

type UserChange =
  | { kind: "create"; input: unknown }
  | { kind: "update"; id: string; input: unknown }
  | { kind: "activate" | "deactivate"; id: string };

export async function changeUser(db: Database, actor: Actor | null, change: UserChange) {
  const administrator = authorizeAdmin(actor);
  const creation = change.kind === "create" ? newBorrowerInput.parse(change.input) : null;
  const password = creation ? await hashPassword(creation.password) : null;
  const profile = change.kind === "update" ? userInput.parse(change.input) : null;

  try {
    return await db.transaction(async (tx) => {
      // Serialize account changes, including the last-active-admin check and bootstrap.
      await tx.execute(sql`select pg_advisory_xact_lock(180309471)`);
      const [activeAdmin] = await tx.select({ id: user.id }).from(user)
        .where(and(eq(user.id, administrator.id), eq(user.role, "admin"), eq(user.active, true)));
      if (!activeAdmin) throw new AccessDenied("Administratoradgang kræves");

      if (change.kind === "create" && creation && password) {
        // The database default is borrower. The web role cannot insert the role column.
        const [{ id }] = await tx.execute<{ id: string }>(sql`
          insert into users (name, email) values (${creation.name}, ${creation.email}) returning id
        `);
        await tx.execute(sql`
          insert into auth_accounts (user_id, account_id, provider_id, password)
          values (${id}, ${id}, 'credential', ${password})
        `);
        await tx.insert(event).values({
          type: "user_created", description: "Lånerkonto oprettet", objectId: id, userId: administrator.id,
        });
        return id;
      }
      if (change.kind === "create") throw new Error("Brugeroprettelsen mangler validerede oplysninger");

      const id = idInput.parse(change.id);
      const [current] = await tx.select({ active: user.active, role: user.role, email: user.email }).from(user)
        .where(eq(user.id, id));
      if (!current) throw new UserConflict("Brugeren findes ikke længere.");

      if (change.kind === "update" && profile) {
        await tx.update(user).set({
          ...profile, updatedAt: new Date(),
          ...(profile.email !== current.email ? { emailVerified: false } : {}),
        }).where(eq(user.id, id));
        await tx.insert(event).values({
          type: "user_updated", description: "Brugeroplysninger redigeret", objectId: id, userId: administrator.id,
        });
        return id;
      }

      const active = change.kind === "activate";
      if (active === current.active) return id;
      if (!active && current.role === "admin") {
        const [other] = await tx.select({ id: user.id }).from(user)
          .where(and(eq(user.role, "admin"), eq(user.active, true), ne(user.id, id))).limit(1);
        if (!other) throw new UserConflict("Den sidste aktive administrator kan ikke deaktiveres.");
      }

      await tx.update(user).set({ active, updatedAt: new Date() }).where(eq(user.id, id));
      if (!active) {
        await tx.delete(session).where(eq(session.userId, id));
        const closed = await tx.update(rfidJob).set({ state: sql`case when expires_at > clock_timestamp()
          then 'cancelled'::rfid_job_state else 'expired'::rfid_job_state end` })
          .where(and(eq(rfidJob.state, "pending"), sql`(${rfidJob.userId} = ${id} or ${rfidJob.adminId} = ${id})`))
          .returning({ id: rfidJob.id, userId: rfidJob.userId, stationId: rfidJob.stationId, state: rfidJob.state });
        const cancelled = closed.filter((job) => job.state === "cancelled");
        if (cancelled.length) await tx.insert(event).values(cancelled.map((job) => ({
          type: "rfid_enrollment" as const, objectId: job.userId, userId: administrator.id,
          description: `RFID-registrering annulleret ved deaktivering (${job.stationId}, ${job.id})`,
        })));
      }
      await tx.insert(event).values({
        type: active ? "user_activated" : "user_deactivated",
        description: active ? "Brugerkonto aktiveret" : "Brugerkonto deaktiveret",
        objectId: id, userId: administrator.id,
      });
      return id;
    });
  } catch (error) {
    const cause = error instanceof Error ? error.cause ?? error : undefined;
    if (cause && typeof cause === "object" && "code" in cause && cause.code === "23505" &&
      "constraint_name" in cause && cause.constraint_name === "users_email_unique") {
      throw new UserConflict("E-mailen tilhører allerede en bruger.");
    }
    throw error;
  }
}
