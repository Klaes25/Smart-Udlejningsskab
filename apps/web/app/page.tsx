import { ClipboardList, Package, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Brand } from "../components/brand";

export default function Home() {
  return <main className="landing shell" id="indhold">
    <header className="flex flex-wrap items-center justify-between gap-4"><Brand /><Link className="button outline-button" href="/login">Log ind</Link></header>
    <section className="landing-hero">
      <span className="landing-mark"><Package size={42} strokeWidth={1.4} aria-hidden="true" /></span>
      <h1>Skolens udstyr.<br />Ét samlet overblik.</h1>
      <p>Find tilgængeligt udstyr, følg dine udlån eller administrér skolens beholdning.</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/bruger" className="button primary-button"><ClipboardList size={18} aria-hidden="true" />Mine udlån</Link>
        <Link href="/admin" className="button outline-button"><ShieldCheck size={18} aria-hidden="true" />Administration</Link>
      </div>
    </section>
  </main>;
}
