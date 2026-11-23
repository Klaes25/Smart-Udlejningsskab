"use client";

import { Archive, Save } from "lucide-react";
import Link from "next/link";
import { useActionState, useRef, useState } from "react";
import { saveEquipment } from "../app/admin/udstyr/actions";
import type { EquipmentRow } from "../lib/data";

export function EquipmentForm({ item }: { item?: EquipmentRow }) {
  const [state, action, pending] = useActionState(
    saveEquipment.bind(null, item ? { kind: "update", id: item.id } : { kind: "create" }), {},
  );
  const [fields, setFields] = useState({
    name: item?.name ?? "",
    category: item?.category ?? "",
    serialNumber: item?.serialNumber ?? "",
    status: item?.status === "maintenance" ? "maintenance" : "available",
    description: item?.description ?? "",
  });

  function field(name: keyof typeof fields) {
    return {
      name,
      value: fields[name],
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
        setFields({ ...fields, [name]: event.currentTarget.value });
      },
    };
  }

  return <form action={action} className="form-stack equipment-form">
    <div className="form-grid">
      <label>Navn<input {...field("name")} maxLength={120} required /></label>
      <label>Kategori<input {...field("category")} maxLength={80} required /></label>
      <label>Serienummer <span className="text-muted font-normal">(valgfrit)</span><input {...field("serialNumber")} maxLength={120} /></label>
      <label>Status<select {...field("status")}>
        <option value="available">Tilgængelig</option><option value="maintenance">Vedligeholdelse</option>
      </select></label>
    </div>
    <label>Beskrivelse <span className="text-muted font-normal">(valgfri)</span><textarea {...field("description")} rows={4} maxLength={2000} /></label>
    {item?.status === "archived" && <p className="text-sm text-muted">Når du gemmer, føres udstyret tilbage til beholdningen med den valgte status.</p>}
    {state.error && <p className="form-error" role="alert">{state.error}</p>}
    <div className="flex flex-wrap gap-3">
      <button className="button primary-button" disabled={pending}><Save size={17} aria-hidden="true" />{pending ? "Gemmer…" : item ? "Gem ændringer" : "Opret udstyr"}</button>
      <Link className="button outline-button" href="/admin/udstyr">Annuller</Link>
    </div>
  </form>;
}

export function ArchiveButton({ id, name }: { id: string; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, action, pending] = useActionState(saveEquipment.bind(null, { kind: "archive", id }), {});
  return <>
    <button className="button outline-button" type="button" onClick={() => dialog.current?.showModal()}>
      <Archive size={17} aria-hidden="true" /> Arkiver udstyr
    </button>
    <dialog ref={dialog} className="confirm-dialog" aria-labelledby="archive-title">
      <h2 id="archive-title">Arkiver udstyr?</h2>
      <p className="my-4 text-muted"><strong>{name}</strong> fjernes fra den aktive beholdning. Udlån og historik bevares.</p>
      <form action={action} className="form-stack">
        {state.error && <p className="form-error" role="alert">{state.error}</p>}
        <div className="flex flex-wrap gap-3">
          <button className="button outline-button" type="button" onClick={() => dialog.current?.close()} autoFocus>Annuller</button>
          <button className="button danger-button" disabled={pending}>{pending ? "Arkiverer…" : "Arkiver"}</button>
        </div>
      </form>
    </dialog>
  </>;
}
