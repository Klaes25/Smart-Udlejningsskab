import { and, asc, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, type Database } from "../db/client.ts";
import { cabinet, cabinetObservation, equipment, event, loan, user } from "../db/schema.ts";
import { stateTopics, type LatestReadings } from "./cabinet-state.ts";
import { AccessDenied, authorizeAdmin, type Actor } from "./access.ts";
import { equipmentInput, idInput, equipmentFilter } from "./validation.ts";
import type { z } from "zod";

export class EquipmentConflict extends Error {}
export class DatabaseUnavailable extends Error {
  constructor() { super("Databasen kunne ikke tilgås"); }
}

export async function readData<T>(query: (db: Database) => Promise<T>): Promise<T> {
  try {
    return await query(getDb());
  } catch {
    throw new DatabaseUnavailable();
  }
}

const activeLoan = and(eq(loan.equipmentId, equipment.id), eq(loan.status, "active"));

export function listEquipment(db: Database, filter: z.output<typeof equipmentFilter> = {}) {
  const { q, status } = filter;
  const searchText = q?.toLowerCase();
  const search = searchText ? or(
    sql`strpos(lower(${equipment.name}), ${searchText}) > 0`,
    sql`strpos(lower(${equipment.category}), ${searchText}) > 0`,
    sql`strpos(lower(${equipment.serialNumber}), ${searchText}) > 0`,
  ) : undefined;
  const condition = status === "on-loan" ? isNotNull(loan.id)
    : status === "available" ? and(eq(equipment.status, status), isNull(loan.id))
    : status ? eq(equipment.status, status) : ne(equipment.status, "archived");

  return db.select({
    id: equipment.id, name: equipment.name, category: equipment.category, description: equipment.description,
    serialNumber: equipment.serialNumber, status: equipment.status, activeLoanId: loan.id,
  }).from(equipment).leftJoin(loan, activeLoan).where(and(condition, search))
    .orderBy(asc(equipment.name), asc(equipment.id)).limit(250);
}

export async function findEquipment(db: Database, id: string) {
  const [item] = await db.select({
    id: equipment.id, name: equipment.name, category: equipment.category, description: equipment.description,
    serialNumber: equipment.serialNumber, status: equipment.status, activeLoanId: loan.id,
  }).from(equipment).leftJoin(loan, activeLoan).where(eq(equipment.id, id));
  return item;
}

export async function dashboardMetrics(db: Database) {
  const [result] = await db.select({
    registered: count(equipment.id),
    available: sql<number>`count(*) filter (where ${equipment.status} = 'available' and ${loan.id} is null)`.mapWith(Number),
    activeLoans: count(loan.id),
  }).from(equipment).leftJoin(loan, activeLoan).where(ne(equipment.status, "archived"));
  return result;
}

export function listLoans(db: Database, userId?: string, limit = 250) {
  return db.select({
    id: loan.id, equipment: equipment.name, user: user.name, status: loan.status,
    startsAt: loan.startsAt, dueAt: loan.dueAt, returnedAt: loan.returnedAt,
  }).from(loan).innerJoin(equipment, eq(equipment.id, loan.equipmentId)).innerJoin(user, eq(user.id, loan.userId))
    .where(userId ? eq(loan.userId, userId) : undefined).orderBy(desc(loan.startsAt), desc(loan.id)).limit(limit);
}

export function listEvents(db: Database, limit = 250) {
  return db.select({
    id: event.id, type: event.type, description: event.description, timestamp: event.timestamp, actor: user.name,
  }).from(event).leftJoin(user, eq(event.userId, user.id)).orderBy(desc(event.timestamp), desc(event.id)).limit(limit);
}

const userSummary = {
  id: user.id, name: user.name, email: user.email, role: user.role, active: user.active, createdAt: user.createdAt,
};

export function listUsers(db: Database, query?: string) {
  const search = query?.toLowerCase();
  return db.select(userSummary).from(user).where(search ? or(
    sql`strpos(lower(${user.name}), ${search}) > 0`,
    sql`strpos(${user.email}, ${search}) > 0`,
  ) : undefined).orderBy(asc(user.name), asc(user.id)).limit(250);
}

export async function findUser(db: Database, id: string) {
  const [result] = await db.select(userSummary).from(user).where(eq(user.id, id));
  return result;
}

export function listCabinets(db: Database) {
  return db.select({
    id: cabinet.id, name: cabinet.name, description: cabinet.description, status: cabinet.status, lastObservedAt: cabinet.lastObservedAt,
  }).from(cabinet).orderBy(asc(cabinet.name), asc(cabinet.id)).limit(250);
}

/** Seneste observation pr. skab for låge, lås og ESP32-forbindelse. */
export async function latestCabinetReadings(db: Database) {
  const rows = await db.selectDistinctOn([cabinetObservation.cabinetId, cabinetObservation.topic], {
    cabinetId: cabinetObservation.cabinetId, topic: cabinetObservation.topic,
    data: cabinetObservation.data, observedAt: cabinetObservation.observedAt,
  }).from(cabinetObservation)
    .where(inArray(cabinetObservation.topic, [...stateTopics]))
    .orderBy(cabinetObservation.cabinetId, cabinetObservation.topic, desc(cabinetObservation.observedAt));
  const byCabinet = new Map<string, LatestReadings>();
  for (const row of rows) {
    const readings = byCabinet.get(row.cabinetId) ?? {};
    readings[row.topic as keyof LatestReadings] = { data: row.data, observedAt: row.observedAt };
    byCabinet.set(row.cabinetId, readings);
  }
  return byCabinet;
}

export type EquipmentRow = Awaited<ReturnType<typeof listEquipment>>[number];
export type LoanRow = Awaited<ReturnType<typeof listLoans>>[number];
export type EventRow = Awaited<ReturnType<typeof listEvents>>[number];

type Change =
  | { kind: "create"; input: unknown }
  | { kind: "update"; id: string; input: unknown }
  | { kind: "archive"; id: string };

export async function changeEquipment(db: Database, actor: Actor | null, change: Change) {
  const administrator = authorizeAdmin(actor);
  return db.transaction(async (tx) => {
    const [activeAdmin] = await tx.select({ id: user.id }).from(user)
      .where(and(eq(user.id, administrator.id), eq(user.active, true), eq(user.role, "admin"))).for("share");
    if (!activeAdmin) throw new AccessDenied("Administratoradgang kræves");
    let saved;
    if (change.kind === "create") {
      // Creation always has a complete, validated set of fields.
      [saved] = await tx.insert(equipment).values(equipmentInput.parse(change.input)).returning();
    } else {
      const id = idInput.parse(change.id);
      const input = change.kind === "archive" ? { status: "archived" as const } : equipmentInput.parse(change.input);
      const [current] = await tx.select({ status: equipment.status }).from(equipment)
        .where(eq(equipment.id, id)).for("update");
      if (!current) throw new EquipmentConflict("Udstyret findes ikke længere.");
      if (change.kind === "archive" && current.status === "archived") return id;
      const [open] = await tx.select({ id: loan.id }).from(loan)
        .where(and(eq(loan.equipmentId, id), eq(loan.status, "active"))).limit(1);
      if (open) throw new EquipmentConflict("Udstyr med et aktivt udlån kan ikke ændres eller arkiveres.");
      [saved] = await tx.update(equipment).set({ ...input, updatedAt: new Date() })
        .where(eq(equipment.id, id)).returning();
    }
    const action = {
      create: ["equipment_created", "Udstyr oprettet"],
      update: ["equipment_updated", "Udstyr opdateret"],
      archive: ["equipment_archived", "Udstyr arkiveret"],
    } as const;
    const [type, description] = action[change.kind];
    await tx.insert(event).values({ type, description: description + ": " + saved.name, objectId: saved.id, userId: administrator.id });
    return saved.id;
  });
}
