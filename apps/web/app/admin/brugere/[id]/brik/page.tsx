import Link from "next/link";
import { notFound } from "next/navigation";
import { RefreshRfidJob, RfidForm } from "../../../../../components/rfid-forms";
import { Badge, PageHeading, Panel } from "../../../../../components/ui";
import { findUser, readData } from "../../../../../lib/data";
import { formatDate } from "../../../../../lib/presentation";
import { jobIdInput } from "../../../../../lib/rfid-protocol";
import { rfidDashboard } from "../../../../../lib/rfid-station";
import { adminForPage } from "../../../../../lib/session";

export const metadata = { title: "Nøglebrik" };

const jobLabels = {
  pending: "Afventer scanning",
  linked: "Tilknyttet",
  rejected: "Brikken kunne ikke tilknyttes",
  cancelled: "Annulleret",
  expired: "Udløbet",
};
const tagLabels = { active: "Aktiv", quarantined: "I karantæne", revoked: "Tilbagekaldt" };

export default async function RfidPage({ params }: PageProps<"/admin/brugere/[id]/brik">) {
  await adminForPage();
  const id = jobIdInput.safeParse((await params).id);
  if (!id.success) notFound();
  const member = await readData((db) => findUser(db, id.data));
  if (member?.role !== "borrower") notFound();
  const { stations, job, tags } = await readData((db) => rfidDashboard(db, member.id));
  const currentTag = tags.some((tag) => tag.state !== "revoked");
  const pending = job?.state === "pending" && job.live && member.active;
  const state = job?.state === "pending" && !pending ? (job.live ? "cancelled" : "expired") : job?.state;

  return <>
    <PageHeading title={`Nøglebrik · ${member.name}`} description="Registrér og administrér lånerens nøglebrik."
      action={<Link className="button outline-button" href={`/admin/brugere/${member.id}`}>Tilbage til bruger</Link>} />
    <Panel title="Registrering">
      <div className="equipment-form form-stack">
        {job && state && <p role="status"><Badge tone={state === "linked" ? "green" : "amber"}>{jobLabels[state]}</Badge>{" "}
          {job.stationId}</p>}
        {pending && job && <>
          <RefreshRfidJob />
          <p>Fjern brikken fra læseren. Vis én brik ved stationen efter et par sekunder. Registreringen udløber efter højst 60 sekunder.</p>
          <RfidForm userId={member.id} intent="cancel" label="Annullér registrering">
            <input type="hidden" name="job" value={job.id} />
          </RfidForm>
        </>}
        {!member.active && <p>Låneren skal være aktiv for at registrere en brik.</p>}
        {!pending && member.active && !currentTag && (stations.length ? (
          <RfidForm userId={member.id} intent="start" label="Start brikregistrering">
            <label>RFID-station<select name="station" required>
              {stations.map((station) => <option key={station.id} value={station.id}>{station.id}</option>)}
            </select></label>
          </RfidForm>
        ) : <p>Ingen RFID-station er konfigureret.</p>)}
      </div>
    </Panel>
    <Panel title="Brikker">
      {tags.length ? <ul className="divide-y divide-line">{tags.map((tag) => <li className="event-row" key={tag.id}>
        <div><Badge tone={tag.state === "active" ? "green" : "amber"}>{tagLabels[tag.state]}</Badge>{" "}
          <time dateTime={tag.createdAt.toISOString()}>{formatDate(tag.createdAt, true)}</time></div>
        <div className="flex flex-wrap gap-2">
          {tag.state === "active" && <RfidForm userId={member.id} intent="quarantined" label="Sæt i karantæne">
            <input type="hidden" name="tag" value={tag.id} />
          </RfidForm>}
          {tag.state !== "revoked" && <RfidForm userId={member.id} intent="revoked" label="Tilbagekald"
            confirmMessage="Tilbagekald denne brik? Den kan kun genaktiveres på samme låner.">
            <input type="hidden" name="tag" value={tag.id} />
          </RfidForm>}
          {member.active && (tag.state === "quarantined" || (tag.state === "revoked" && !currentTag)) &&
            <RfidForm userId={member.id} intent="active" label="Genaktivér"
              confirmMessage="Genaktivér denne brik på denne låner?">
              <input type="hidden" name="tag" value={tag.id} />
            </RfidForm>}
        </div>
      </li>)}</ul> : <p className="equipment-form">Der er endnu ingen brik på kontoen.</p>}
    </Panel>
  </>;
}
