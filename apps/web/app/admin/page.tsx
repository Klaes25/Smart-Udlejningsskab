import { Archive, CircleCheck, ClipboardList, LockKeyhole, Plus, Radio, Server } from "lucide-react";
import Link from "next/link";
import { EventList, LoanTable } from "../../components/records";
import { Badge, Empty, PageHeading, Panel } from "../../components/ui";
import { dashboardMetrics, listCabinets, listEvents, listLoans, readData } from "../../lib/data";
import { cabinetLabels, formatDate } from "../../lib/presentation";
import { adminForPage } from "../../lib/session";

export const metadata = { title: "Overblik" };

export default async function AdminPage() {
  await adminForPage();
  const [metrics, loans, events, cabinets] = await readData((db) => Promise.all([
    dashboardMetrics(db), listLoans(db, undefined, 5), listEvents(db, 5), listCabinets(db),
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
    <Panel title="Skabe" action={<Badge>Hardware ikke integreret</Badge>}>
      <dl className="hardware-row">
        <div><LockKeyhole size={18} aria-hidden="true" /><dt>Låsetilstand</dt><dd>Ukendt</dd></div>
        <div><Radio size={18} aria-hidden="true" /><dt>Forbindelse</dt><dd>Ikke integreret</dd></div>
      </dl>
      {cabinets.length ? <ul className="divide-y divide-line border-t border-line">{cabinets.map((item) =>
        <li key={item.id} className="event-row"><div className="min-w-0"><strong>{item.name}</strong>{item.description && <p className="break-words text-muted">{item.description}</p>}</div>
          <div className="flex flex-wrap items-center gap-2"><Badge>{cabinetLabels[item.status]}</Badge>
            <span className="text-sm text-muted">{item.lastObservedAt ? "Observeret " + formatDate(item.lastObservedAt, true) : "Ingen observation"}</span></div>
        </li>)}</ul> : <Empty icon={Server} title="Ingen skabe registreret endnu" />}
    </Panel>
    <Panel title="Seneste udlån" action={<Link className="text-link" href="/admin/udlaan">Se udlån</Link>}><LoanTable items={loans} /></Panel>
    <Panel title="Seneste hændelser" action={<Link className="text-link" href="/admin/haendelser">Se hændelseslog</Link>}><EventList items={events} /></Panel>
  </>;
}
