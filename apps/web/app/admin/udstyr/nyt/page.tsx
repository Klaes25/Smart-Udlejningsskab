import { EquipmentForm } from "../../../../components/equipment-form";
import { PageHeading, Panel } from "../../../../components/ui";
import { adminForPage } from "../../../../lib/session";

export const metadata = { title: "Opret udstyr" };

export default async function NewEquipmentPage() {
  await adminForPage();
  return <>
    <PageHeading title="Opret udstyr" description="Tilføj en genstand til beholdningen." />
    <Panel title="Udstyrsoplysninger"><EquipmentForm /></Panel>
  </>;
}
