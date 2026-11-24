import Link from "next/link";
import { LogoutButton } from "../../components/auth-controls";
import { Brand } from "../../components/brand";
import { AdminNav } from "../../components/nav";
import { adminForPage } from "../../lib/session";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const actor = await adminForPage();
  return <div className="workspace">
    <aside className="sidebar">
      <div className="side-brand"><Brand /></div>
      <AdminNav />
      <div className="side-footer"><Link href="/bruger">Brugerområde</Link><LogoutButton /></div>
    </aside>
    <div className="work-area">
      <header className="topbar"><span>Administration</span><div className="active-user"><span className="avatar" aria-hidden="true">{actor.name.slice(0, 1).toUpperCase()}</span><span>{actor.name}</span></div></header>
      <main id="indhold" className="work-content">{children}</main>
    </div>
  </div>;
}
