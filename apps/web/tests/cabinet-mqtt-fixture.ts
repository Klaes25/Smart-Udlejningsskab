import { eq } from "drizzle-orm";
import { connectDatabase } from "../db/client.ts";
import { cabinet, cabinetControl, cabinetJournal, equipment, loan, rfidTag, user } from "../db/schema.ts";
import { cabinetReconciliation, reconcileCabinet } from "../lib/cabinet-control.ts";
import { hashToken } from "../lib/pi-ingest.ts";
import { digestUid, rfidUidKey } from "../lib/rfid-protocol.ts";

// Invoked only by the isolated integration runner.
const url = process.env.TEST_CONTROL_OWNER_URL;
const token = process.env.CABINET_TEST_TOKEN;
if (!url || !url.endsWith("/skab_control_mqtt") || new URL(url).hostname !== "127.0.0.1" || !token) {
  throw new Error("Kræver isoleret loopback-database");
}
const { db, close } = connectDatabase(url);
try {
  const operation = process.argv[2];
  if (operation === "seed") {
    if ((await db.select({ id: user.id }).from(user)).length) throw new Error("Databasen skal være tom");
    const [, borrower] = await db.insert(user).values([
      { name: "MQTT-testadmin", email: "mqtt-admin@example.test", role: "admin" },
      { name: "MQTT-testlåner", email: "mqtt-borrower@example.test" },
    ]).returning();
    const [item] = await db.insert(equipment).values({ name: "Testutstyr", category: "Test" }).returning();
    const [target] = await db.insert(cabinet).values({ name: "MQTT-testskab", slug: "skab1", ingestTokenHash: hashToken(token) }).returning();
    await db.insert(cabinetControl).values({ cabinetId: target.id, equipmentId: item.id, cameraLabel: "usb_stik" });
    await db.insert(rfidTag).values({ userId: borrower.id, digest: digestUid("11:22:33:44", rfidUidKey()) });
  } else {
    const [target] = await db.select().from(cabinet).where(eq(cabinet.slug, "skab1"));
    if (operation === "reconcile") {
      const [admin] = await db.select({ id: user.id, role: user.role }).from(user).where(eq(user.role, "admin"));
      const details = await cabinetReconciliation(db, target.id);
      if (!details?.state || details.state.journal_count !== 0 || details.state.phase !== "recovery") process.exitCode = 2;
      else await reconcileCabinet(db, admin, target.id, {
        state: details.state, present: true, note: "Fysisk kontrol simuleret i isoleret MQTT-prøve",
        lastEventId: details.lastEventId,
      });
    } else if (operation === "check") {
      const loans = await db.select({ status: loan.status }).from(loan);
      const journal = await db.select({ kind: cabinetJournal.kind }).from(cabinetJournal)
        .where(eq(cabinetJournal.cabinetId, target.id));
      if (loans.length !== 1 || loans[0].status !== "returned" ||
          journal.filter((item) => item.kind === "session_confirmed").length !== 2 ||
          !journal.some((item) => item.kind === "recovery_resolved")) {
        throw new Error("Forventede MQTT-commit mangler");
      }
    } else throw new Error("Ukendt testhandling");
  }
} finally {
  await close();
}
