import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeading, Panel } from "../../../../components/ui";
import { UserForm, UserStatusForm } from "../../../../components/user-form";
import { findUser, readData } from "../../../../lib/data";
import { adminForPage } from "../../../../lib/session";
import { idInput } from "../../../../lib/validation";

export const metadata = { title: "Redigér bruger" };

export default async function UserPage({ params }: PageProps<"/admin/brugere/[id]">) {
  await adminForPage();
  const id = idInput.safeParse((await params).id);
  if (!id.success) notFound();
  const member = await readData((db) => findUser(db, id.data));
  if (!member) notFound();

  return <>
    <PageHeading title={member.name} description={member.role === "admin" ? "Administratorkonto" : "Lånerkonto"}
      action={<Link className="button outline-button" href="/admin/brugere">Tilbage til brugere</Link>} />
    {member.role === "borrower" && <Panel title="Nøglebrik">
      <div className="equipment-form"><Link className="button outline-button" href={`/admin/brugere/${member.id}/brik`}>
        Administrér nøglebrik
      </Link></div>
    </Panel>}
    <Panel title="Brugeroplysninger"><UserForm member={member} /></Panel>
    <Panel title="Kontostatus" action={<Badge tone={member.active ? "green" : "amber"}>
      {member.active ? "Aktiv" : "Deaktiveret"}
    </Badge>}>
      <UserStatusForm id={member.id} name={member.name} active={member.active} />
    </Panel>
  </>;
}
