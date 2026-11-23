"use client";

import { useRouter } from "next/navigation";

export default function ErrorPage() {
  const router = useRouter();
  return <main id="indhold" className="shell py-12"><section className="panel p-6">
    <h1>Oplysningerne kunne ikke hentes</h1><p className="mt-2 mb-5 text-muted">Tjenesten kan være midlertidigt utilgængelig.</p>
    <button className="button primary-button" type="button" onClick={() => router.refresh()}>Prøv igen</button>
  </section></main>;
}
