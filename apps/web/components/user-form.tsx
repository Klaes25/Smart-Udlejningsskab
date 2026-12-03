"use client";

import Link from "next/link";
import { minPasswordLength } from "../lib/password-policy";
import { useActionState, useRef } from "react";
import { saveUser, type UserActionState } from "../app/admin/brugere/actions";

function Feedback({ state }: { state: UserActionState }) {
  return <>
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    {state.success && <p role="status">{state.success}</p>}
  </>;
}

export function UserForm({ member }: { member?: { id: string; name: string; email: string } }) {
  const [state, action, pending] = useActionState(
    saveUser.bind(null, member ? { kind: "update", id: member.id } : { kind: "create" }), {},
  );

  return <form action={action} className="form-stack equipment-form">
    <div className="form-grid">
      <label>Navn<input name="name" maxLength={120} defaultValue={member?.name} required /></label>
      <label>E-mail<input name="email" type="email" maxLength={254} defaultValue={member?.email} required /></label>
    </div>
    {!member && <label>Adgangskode
      <input name="password" type="password" autoComplete="new-password" minLength={minPasswordLength} maxLength={128}
        aria-describedby="borrower-password-help" required />
      <small id="borrower-password-help" className="text-muted">Generér en unik adgangskode på mindst {minPasswordLength} tegn i en adgangskodeadministrator. Giv kun adgangskoden til låneren via en godkendt, fortrolig kanal.</small>
    </label>}
    <Feedback state={state} />
    {state.createdUserId && <div><Link className="text-link" href={`/admin/brugere/${state.createdUserId}/brik`}>
      Tilknyt nøglebrik til den nye låner
    </Link></div>}
    <div><button className="button primary-button" disabled={pending}>
      {pending ? "Gemmer…" : member ? "Gem ændringer" : "Opret låner"}
    </button></div>
  </form>;
}

export function UserStatusForm({ id, name, active }: { id: string; name: string; active: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, action, pending] = useActionState(async (previous: UserActionState, form: FormData) => {
    const result = await saveUser({ kind: active ? "deactivate" : "activate", id }, previous, form);
    if (result.success) dialog.current?.close();
    return result;
  }, {});
  return <div className="form-stack equipment-form">
    {active ? <>
      <div><button className="button outline-button" type="button" onClick={() => dialog.current?.showModal()}>
        Deaktivér konto
      </button></div>
      <dialog ref={dialog} className="confirm-dialog" aria-labelledby="deactivate-user-title">
        <h2 id="deactivate-user-title">Deaktivér konto?</h2>
        <p className="my-4 text-muted"><strong>{name}</strong> mister adgangen, og eksisterende sessioner afsluttes.</p>
        <form action={action} className="form-stack">
          {state.error && <p className="form-error" role="alert">{state.error}</p>}
          <div className="flex flex-wrap gap-3">
            <button className="button outline-button" type="button" onClick={() => dialog.current?.close()} disabled={pending} autoFocus>Annuller</button>
            <button className="button danger-button" disabled={pending}>{pending ? "Deaktiverer…" : "Deaktivér"}</button>
          </div>
        </form>
      </dialog>
    </> : <form action={action}>
      <button className="button primary-button" disabled={pending}>{pending ? "Aktiverer…" : "Aktivér konto"}</button>
    </form>}
    <Feedback state={state} />
  </div>;
}
