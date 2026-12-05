"use client";

import { useActionState } from "react";
import { confirmReconciliation, type ReconciliationFeedback } from "./actions";

export function ReconcileForm({ id, snapshot, borrowers, resolve }: {
  id: string;
  snapshot: Record<string, string | number>;
  borrowers: { id: string; name: string }[];
  resolve: boolean;
}) {
  const [feedback, action, pending] = useActionState(confirmReconciliation.bind(null, id), {} as ReconciliationFeedback);
  return <form className="equipment-form form-stack" action={action}>
    {Object.entries(snapshot).map(([field, value]) => <input type="hidden" name={field} value={value} key={field} />)}
    <label>Hvor er udstyret?
      <select name="inventory" defaultValue="" required>
        <option value="" disabled>Vælg fysisk placering</option>
        <option value="present">Udstyret er i skabet</option>
        <option value="absent">Udstyret er hos låneren</option>
      </select>
    </label>
    <label>Låner ved udlån
      <select name="borrower" defaultValue="">
        <option value="">Vælg en låner</option>
        {borrowers.map((borrower) => <option key={borrower.id} value={borrower.id}>{borrower.name}</option>)}
      </select>
    </label>
    <label>Afstemningsnote<input name="note" minLength={4} maxLength={120} required /></label>
    <label><input type="checkbox" name="checked" required /> Jeg har fysisk kontrolleret udstyret, lågen og låsens position.</label>
    {feedback.error && <p role="alert" className="form-error">{feedback.error}</p>}
    {feedback.success && <p role="status">Afstemningen er gemt. Opdatér status efter journalsynkronisering.</p>}
    <div><button className="button primary-button" disabled={pending}>
      {pending ? "Gemmer…" : resolve ? "Gem afstemning og afslut gendannelse" : "Gem afstemning"}
    </button></div>
  </form>;
}
