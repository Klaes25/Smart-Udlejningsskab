import Link from "next/link";
import { notFound } from "next/navigation";
import { ArchiveButton, EquipmentForm } from "../../../../components/equipment-form";
import { EquipmentStatus } from "../../../../components/records";
import { PageHeading, Panel } from "../../../../components/ui";
import { findEquipment, readData } from "../../../../lib/data";
import { adminForPage } from "../../../../lib/session";
import { idInput } from "../../../../lib/validation";

export const metadata = { title: "Udstyrsoplysninger" };

export default async function EditEquipmentPage({ params }: PageProps<"/admin/udstyr/[id]">) {
  await adminForPage();
  const id = idInput.safeParse((await params).id);
  if (!id.success) notFound();
  const item = await readData((db) => findEquipment(db, id.data));
  if (!item) notFound();

  return <>
    <PageHeading title={item.name} description={item.activeLoanId ? "Udstyret har et aktivt udlån." : "Vedligehold oplysninger og status."}
      action={item.activeLoanId || item.status === "archived" ? undefined : <ArchiveButton id={item.id} name={item.name} />} />
    <Panel title="Udstyrsoplysninger" action={<EquipmentStatus item={item} />}>
      {item.activeLoanId ? <div className="p-6">
        <dl className="form-grid"><div><dt className="text-muted">Kategori</dt><dd>{item.category}</dd></div>
          <div><dt className="text-muted">Serienummer</dt><dd>{item.serialNumber ?? "—"}</dd></div></dl>
        {item.description && <p className="my-4 whitespace-pre-wrap break-words">{item.description}</p>}
        <Link href="/admin/udstyr" className="text-link mt-4 inline-block">Tilbage til udstyr</Link>
      </div> : <EquipmentForm key={item.id} item={item} />}
    </Panel>
  </>;
}
