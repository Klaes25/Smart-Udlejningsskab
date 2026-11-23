import { ClipboardList, History, Package } from "lucide-react";
import Link from "next/link";
import type { EquipmentRow, EventRow, LoanRow } from "../lib/data";
import { equipmentLabels, equipmentStatus, eventLabels, formatDate } from "../lib/presentation";
import { Badge, Empty } from "./ui";

export function EquipmentStatus({ item }: { item: EquipmentRow }) {
  const tones = { available: "green", "on-loan": "blue", maintenance: "amber", archived: "neutral" } as const;
  const status = equipmentStatus(item);
  return <Badge tone={tones[status]}>{equipmentLabels[status]}</Badge>;
}

export function EquipmentTable({ items, filtered = false, editable = false, showSerial = true }: {
  items: readonly EquipmentRow[]; filtered?: boolean; editable?: boolean; showSerial?: boolean;
}) {
  if (!items.length) return <Empty icon={Package} title={filtered ? "Ingen resultater" : "Intet udstyr registreret endnu"}>
    {filtered && <p className="text-sm text-muted">Prøv en anden søgning eller et andet filter.</p>}
  </Empty>;
  return <div className="table-scroll" tabIndex={0} role="region" aria-label="Udstyrstabel">
    <table>
      <thead><tr><th scope="col">Udstyr</th><th scope="col">Kategori</th>{showSerial && <th scope="col">Serienummer</th>}<th scope="col">Status</th>{editable && <th scope="col">Handling</th>}</tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <th scope="row">{item.name}{item.description && <p className="table-description">{item.description}</p>}</th>
        <td>{item.category}</td>{showSerial && <td className="text-muted">{item.serialNumber ?? "—"}</td>}<td><EquipmentStatus item={item} /></td>
        {editable && <td><Link className="text-link" href={`/admin/udstyr/${item.id}`}>{item.activeLoanId ? "Vis" : "Rediger"}<span className="sr-only"> {item.name}</span></Link></td>}
      </tr>)}</tbody>
    </table>
  </div>;
}

export function LoanTable({ items, showUser = true }: { items: readonly LoanRow[]; showUser?: boolean }) {
  if (!items.length) return <Empty icon={ClipboardList} title="Ingen udlån registreret endnu" />;
  return <div className="table-scroll" tabIndex={0} role="region" aria-label="Udlånstabel">
    <table>
      <thead><tr><th scope="col">Udstyr</th>{showUser && <th scope="col">Låner</th>}<th scope="col">Udlånt</th><th scope="col">Frist</th><th scope="col">Afleveret</th><th scope="col">Status</th></tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <th scope="row">{item.equipment}</th>{showUser && <td>{item.user}</td>}
        <td><time dateTime={item.startsAt.toISOString()}>{formatDate(item.startsAt)}</time></td>
        <td><time dateTime={item.dueAt.toISOString()}>{formatDate(item.dueAt)}</time></td>
        <td>{item.returnedAt ? <time dateTime={item.returnedAt.toISOString()}>{formatDate(item.returnedAt)}</time> : "—"}</td>
        <td><Badge tone={item.status === "active" ? "blue" : "neutral"}>{item.status === "active" ? "Aktivt" : "Afleveret"}</Badge></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function EventList({ items }: { items: readonly EventRow[] }) {
  if (!items.length) return <Empty icon={History} title="Ingen hændelser registreret endnu" />;
  return <ul className="divide-y divide-line">{items.map((item) => <li key={item.id} className="event-row">
    <div><p className="font-semibold break-words">{item.description}</p><p className="text-sm text-muted">{item.actor ?? "Ingen brugerreference"}</p></div>
    <div className="flex flex-wrap items-center gap-3"><Badge>{eventLabels[item.type]}</Badge>
      <time className="text-sm text-muted" dateTime={item.timestamp.toISOString()}>{formatDate(item.timestamp, true)}</time>
    </div>
  </li>)}</ul>;
}
