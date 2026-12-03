import { Archive, CircleCheck, ClipboardList, DoorClosed, LockKeyhole, Plus, Radio, Server } from "lucide-react";
import Link from "next/link";
import { EventList, LoanTable } from "../../components/records";
import { Badge, Empty, PageHeading, Panel } from "../../components/ui";
import { describeCabinetState } from "../../lib/cabinet-state";
import { dashboardMetrics, latestCabinetReadings, listCabinets, listEvents, listLoans, readData } from "../../lib/data";
import { cabinetLabels, formatDate } from "../../lib/presentation";
import { adminForPage } from "../../lib/session";

export const metadata = { title: "Overblik" };

export default async function AdminPage() {
  await adminForPage();
  const [metrics, loans, events, cabinets, readings] = await readData((db) => Promise.all([
    dashboardMetrics(db), listLoans(db, undefined, 5), listEvents(db, 5), listCabinets(db), latestCabinetReadings(db),
  ]));
  const at = (date: Date) => formatDate(date, true);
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
    <Panel title="Skabe">
      {cabinets.length ? <ul className="divide-y divide-line border-t border-line">{cabinets.map((item) => {
        const state = describeCabinetState(readings.get(item.id) ?? {}, at);
        const parts = [
          { label: "Låge", icon: DoorClosed, value: state.door },
          { label: "Lås", icon: LockKeyhole, value: state.lock },
          { label: "ESP32", icon: Radio, value: state.esp32 },
        ];
        return <li key={item.id} aria-label={item.name}>
          <div className="event-row"><div className="min-w-0"><strong>{item.name}</strong>{item.description && <p className="break-words text-muted">{item.description}</p>}</div>
            <div className="flex flex-wrap items-center gap-2"><Badge>{cabinetLabels[item.status]}</Badge>
              <span className="text-sm text-muted">{item.lastObservedAt ? "Seneste observation " + at(item.lastObservedAt) : "Ingen observation"}</span></div>
          </div>
          <dl className="hardware-row">{parts.map(({ label, icon: Icon, value }) =>
            <div key={label}><Icon size={18} aria-hidden="true" /><dt>{label}</dt>
              <dd><Badge tone={value.tone}>{value.label}</Badge> <span className="text-sm text-muted font-normal">{value.detail}</span></dd></div>)}
          </dl>
        </li>;
      })}</ul> : <Empty icon={Server} title="Ingen skabe registreret endnu" />}
      <p className="border-t border-line p-4 text-sm text-muted">Tilstanden er den seneste, Pi&apos;en har rapporteret. Låge og lås vises kun som kendte, mens ESP32&apos;en er online.</p>
    </Panel>
    <Panel title="Seneste udlån" action={<Link className="text-link" href="/admin/udlaan">Se udlån</Link>}><LoanTable items={loans} /></Panel>
    <Panel title="Seneste hændelser" action={<Link className="text-link" href="/admin/haendelser">Se hændelseslog</Link>}><EventList items={events} /></Panel>
  </>;
}
