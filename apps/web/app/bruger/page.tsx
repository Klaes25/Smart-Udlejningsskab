import Link from "next/link";
import { redirect } from "next/navigation";
import { LogoutButton } from "../../components/auth-controls";
import { Brand } from "../../components/brand";
import { EquipmentTable, LoanTable } from "../../components/records";
import { PageHeading, Panel } from "../../components/ui";
import { listEquipment, listLoans, readData } from "../../lib/data";
import { currentActor } from "../../lib/session";

export const metadata = { title: "Brugerområde" };

export default async function BorrowerPage() {
  const actor = await currentActor();
  if (!actor) redirect("/login");
  const [items, loans] = await readData((db) => Promise.all([listEquipment(db), listLoans(db, actor.id)]));
  return <div className="shell borrower">
    <header className="flex flex-wrap justify-between items-center gap-4 mb-8"><Brand /><div className="flex flex-wrap items-center gap-4">
      {actor.role === "admin" && <Link className="text-link" href="/admin">Administration</Link>}<LogoutButton />
    </div></header>
    <main id="indhold" className="work-content compact">
      <PageHeading title="Brugerområde" description="Se lagerstatus og følg dine registrerede udlån." />
      <Panel title="Mine udlån"><LoanTable items={loans} showUser={false} /></Panel>
      <Panel title="Udstyr i beholdning"><EquipmentTable items={items} showSerial={false} /></Panel>
    </main>
  </div>;
}
