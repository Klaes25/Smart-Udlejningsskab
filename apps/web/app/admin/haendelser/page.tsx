import { EventList } from "../../../components/records";
import { PageHeading, Panel } from "../../../components/ui";
import { listEvents, readData } from "../../../lib/data";
import { adminForPage } from "../../../lib/session";

export const metadata = { title: "Hændelseslog" };

export default async function EventsPage() {
  await adminForPage();
  const events = await readData(listEvents);
  return <><PageHeading title="Hændelseslog" description="De seneste registrerede ændringer i systemet." />
    <Panel title="Registrerede hændelser"><EventList items={events} /></Panel></>;
}
