"use client";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <section className="panel p-6"><h1>Oplysningerne kunne ikke hentes</h1>
    <p className="mt-2 mb-5 text-muted">Kontrollér forbindelsen, og prøv igen.</p>
    <button className="button primary-button" type="button" onClick={reset}>Prøv igen</button>
  </section>;
}
