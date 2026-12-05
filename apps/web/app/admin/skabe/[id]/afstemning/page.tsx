import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Badge, PageHeading, Panel } from "../../../../../components/ui";
import { cabinetReconciliation } from "../../../../../lib/cabinet-control";
import { readData } from "../../../../../lib/data";
import { formatDate } from "../../../../../lib/presentation";
import { adminForPage } from "../../../../../lib/session";
import { ReconcileForm } from "./form";

export const metadata = { title: "Afstem skab" };
const phase = { idle: "Klar", recovery: "Gendannelse", waiting_for_open: "Afventer åbning", open: "Åben session",
  settling: "Afventer kamera", awaiting_capture: "Afventer billede", awaiting_result: "Afventer vurdering" };

export default async function ReconciliationPage({ params }: PageProps<"/admin/skabe/[id]/afstemning">) {
  await adminForPage();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const cabinet = await readData((db) => cabinetReconciliation(db, id.data));
  if (!cabinet) notFound();
  const state = cabinet.fresh ? cabinet.state : null;
  const review = cabinet.entries.some((entry) => entry.needsReview);
  const canReconcile = cabinet.equipment && state && state.storage_ok && state.door_known && state.door_closed &&
    !state.pending_request_id && (review || state.journal_count === 0) &&
    (state.phase === "recovery" || (state.phase === "idle" && (cabinet.open || review)));

  return <>
    <PageHeading title={`Afstem skab · ${cabinet.name}`}
      description="Kontrollér fysisk udstyr og lås, før du afslutter en uafklaret session."
      action={<Link className="button outline-button" href="/admin">Tilbage til overblik</Link>} />
    <Panel title="Skabets aktuelle status">
      <div className="equipment-form form-stack">
        <p><Badge tone={state?.phase === "idle" ? "green" : "amber"}>{state ? phase[state.phase] : "Ukendt"}</Badge></p>
        <p>Journal i ESP32 {state ? state.journal_count : "ukendt"}. Låge {
          state?.door_known ? state.door_closed ? "lukket" : "åben" : "ukendt"}.</p>
        <p>Låsestyring {state ? state.lock_ready ? "klar" : "ikke klar" : "ukendt"}. Låseposition kontrolleres særskilt.</p>
        {state?.simulated && <p role="status">ESP32 melder tørtest for relæet.</p>}
        <p>Registreret udstyr {cabinet.equipment ?? "ingen tilknytning"}. Aktivt udlån {cabinet.current?.borrower ?? "ingen"}.</p>
        {cabinet.recoveryUntil && cabinet.recoveryUntil > new Date() && state?.phase === "recovery" &&
          <p role="status">Afstemningen er gemt. Afventer ESP32.</p>}
      </div>
    </Panel>
    <Panel title="Fysisk afstemning">
      {canReconcile ? <ReconcileForm id={id.data} resolve={state.phase === "recovery" && state.journal_count === 0}
        snapshot={{ boot_id: state.boot_id, session_id: state.session_id, recovery_id: state.recovery_id,
          journal_count: state.journal_count, lastEventId: cabinet.lastEventId }} borrowers={cabinet.borrowers} />
        : <p className="equipment-form">Afstemning kræver en frisk status, lukket låge, fungerende journal og en uafklaret session
          eller gendannelse. Vent på journalsynkronisering, hvis der endnu ikke er en post til manuel afstemning.</p>}
    </Panel>
    <Panel title="Seneste journalhændelser">
      {cabinet.entries.length ? <ul className="divide-y divide-line">{cabinet.entries.map((entry) =>
        <li key={entry.id} className="event-row">
          <div><Badge tone={entry.needsReview ? "amber" : "neutral"}>{entry.needsReview ? "Til afstemning" : "Gemt"}</Badge>
            <p>{entry.kind} · {formatDate(entry.createdAt, true)}</p></div>
          <code>{entry.id}</code>
        </li>)}</ul> : <p className="equipment-form">Ingen journalhændelser modtaget.</p>}
    </Panel>
  </>;
}
