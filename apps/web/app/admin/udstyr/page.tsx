import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { EquipmentTable } from "../../../components/records";
import { PageHeading } from "../../../components/ui";
import { listEquipment, readData } from "../../../lib/data";
import { equipmentLabels } from "../../../lib/presentation";
import { adminForPage } from "../../../lib/session";
import { equipmentFilter } from "../../../lib/validation";

export const metadata = { title: "Udstyr" };

export default async function EquipmentPage({ searchParams }: PageProps<"/admin/udstyr">) {
  await adminForPage();
  const search = equipmentFilter.parse(await searchParams);
  const items = await readData((db) => listEquipment(db, search));
  return <>
    <PageHeading title="Udstyr" description="Søg i beholdningen og vedligehold registreringer."
      action={<Link href="/admin/udstyr/nyt" className="button primary-button"><Plus size={18} aria-hidden="true" />Opret udstyr</Link>} />
    <section className="panel" aria-label="Beholdning">
      <form action="/admin/udstyr" className="filters">
        <label><span>Søg efter udstyr</span><span className="search-field block"><Search size={17} aria-hidden="true" /><input type="search" name="q" maxLength={120} defaultValue={search.q ?? ""} placeholder="Navn, kategori eller serienummer" /></span></label>
        <label><span>Status</span><select name="status" defaultValue={search.status ?? ""}>
          <option value="">I beholdning</option>{Object.entries(equipmentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button className="button outline-button">Søg</button>
        {(search.q || search.status) && <Link className="text-link self-center" href="/admin/udstyr">Nulstil</Link>}
      </form>
      <EquipmentTable items={items} editable filtered={Boolean(search.q || search.status)} />
      {items.length === 250 && <p className="border-t border-line p-4 text-sm text-muted">Viser op til 250 resultater. Brug søgning til at indsnævre listen.</p>}
    </section>
  </>;
}
