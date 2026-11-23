import { Search, Users } from "lucide-react";
import Link from "next/link";
import { Badge, Empty, PageHeading, Panel } from "../../../components/ui";
import { UserForm } from "../../../components/user-form";
import { listUsers, readData } from "../../../lib/data";
import { formatDate } from "../../../lib/presentation";
import { adminForPage } from "../../../lib/session";
import { userSearch } from "../../../lib/validation";

export const metadata = { title: "Brugere" };

export default async function UsersPage({ searchParams }: PageProps<"/admin/brugere">) {
  await adminForPage();
  const query = userSearch.parse((await searchParams).q);
  const users = await readData((db) => listUsers(db, query));
  return <>
    <PageHeading title="Brugere" description="Find konti, redigér oplysninger og administrér adgang." />
    <Panel title="Opret låner"><UserForm /></Panel>
    <Panel title="Registrerede brugere">
      <form action="/admin/brugere" className="filters">
        <label><span>Søg efter navn eller e-mail</span><span className="search-field block">
          <Search size={17} aria-hidden="true" /><input type="search" name="q" maxLength={254} defaultValue={query} />
        </span></label>
        <button className="button outline-button">Søg</button>
        {query && <Link className="text-link self-center" href="/admin/brugere">Nulstil</Link>}
      </form>
      {users.length ? <div tabIndex={0} role="region" aria-label="Brugertabel" className="table-scroll">
        <table><thead><tr><th scope="col">Navn</th><th scope="col">E-mail</th><th scope="col">Rolle</th><th scope="col">Status</th><th scope="col">Oprettet</th></tr></thead>
          <tbody>{users.map((item) => <tr key={item.id}>
            <th scope="row"><Link className="text-link" href={`/admin/brugere/${item.id}`}>{item.name}</Link></th>
            <td>{item.email}</td><td><Badge>{item.role === "admin" ? "Administrator" : "Låner"}</Badge></td>
            <td><Badge tone={item.active ? "green" : "amber"}>{item.active ? "Aktiv" : "Deaktiveret"}</Badge></td>
            <td><time dateTime={item.createdAt.toISOString()}>{formatDate(item.createdAt)}</time></td></tr>)}</tbody>
        </table>
      </div> : <Empty icon={Users} title={query ? "Ingen brugere matcher søgningen" : "Ingen brugere registreret endnu"} />}
      {users.length === 250 && <p className="border-t border-line p-4 text-sm text-muted">Viser op til 250 resultater. Brug søgning til at indsnævre listen.</p>}
    </Panel>
  </>;
}
