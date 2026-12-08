import { Archive, CircleCheck, ClipboardList, Plus } from "lucide-react";
import Link from "next/link";
import { EventList, LoanTable } from "../../components/records";
import { PageHeading, Panel } from "../../components/ui";
import { CabinetMonitoring } from "../../components/cabinet-monitoring";
import { monitorCabinets } from "../../lib/cabinet-monitoring";
import { dashboardMetrics, listEvents, listLoans, readData } from "../../lib/data";
import { trainingEnabled } from "../../lib/training";
import { adminForPage } from "../../lib/session";

export const metadata = { title: "Overblik" };

export default async function AdminPage() {
  await adminForPage();
  const [metrics, loans, events, cabinets] = await readData((db) => Promise.all([
    dashboardMetrics(db), listLoans(db, undefined, 5), listEvents(db, 5), monitorCabinets(db),
  ]));
  const metricsCards = [
    { label: "Udstyr i beholdning", value: metrics.registered, icon: Archive, note: "Registreret udstyr ekskl. arkiv" },
    { label: "Aktive udlån", value: metrics.activeLoans, icon: ClipboardList, note: "Udlån med åben aflevering" },
    { label: "Tilgængeligt udstyr", value: metrics.available, icon: CircleCheck, note: "Klar til udlån" },
  ];
  return <>
    <PageHeading title="Overblik" description="Følg beholdningen, udlån og ændringer i systemet."
      action={<Link href="/admin/udstyr/nyt" className="button primary-button"><Plus size={18} aria-hidden="true" />Opret udstyr</Link>} />
    <dl className="metric-grid">{metricsCards.map(({ label, value, icon: Icon, note }) =>
      <div className="panel metric" key={label}><div className="flex justify-between gap-2 items-start"><dt>{label}</dt>
        <span className="metric-icon"><Icon size={20} aria-hidden="true" /></span></div>
        <dd>{value.toLocaleString("da-DK")}</dd><p>{note}</p>
      </div>)}</dl>
    <Panel title="Skabe" action={trainingEnabled() && <Link className="text-link" href="/admin/skabe/ai-traening">AI-træning</Link>}><CabinetMonitoring initial={cabinets} /></Panel>
    <Panel title="Seneste udlån" action={<Link className="text-link" href="/admin/udlaan">Se udlån</Link>}><LoanTable items={loans} /></Panel>
    <Panel title="Seneste hændelser" action={<Link className="text-link" href="/admin/haendelser">Se hændelseslog</Link>}><EventList items={events} /></Panel>
  </>;
}
