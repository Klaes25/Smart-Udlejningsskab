"use client";

import type { ReactNode } from "react";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { manageRfid, type RfidActionState } from "../app/admin/brugere/[id]/brik/actions";

export function RfidForm({ userId, intent, children, label, confirmMessage }: {
  userId: string;
  intent: Parameters<typeof manageRfid>[1];
  children?: ReactNode;
  label: string;
  confirmMessage?: string;
}) {
  const [state, action, pending] = useActionState(manageRfid.bind(null, userId, intent), {} as RfidActionState);
  return <form className="form-stack" action={action} onSubmit={(event) => {
    if (confirmMessage && !window.confirm(confirmMessage)) event.preventDefault();
  }}>
    {children}
    {state.error && <p role="alert" className="form-error">{state.error}</p>}
    <div><button className="button outline-button" disabled={pending}>{pending ? "Vent…" : label}</button></div>
  </form>;
}

export function RefreshRfidJob() {
  const router = useRouter();
  useEffect(() => {
    const interval = window.setInterval(() => router.refresh(), 2_000);
    return () => window.clearInterval(interval);
  }, [router]);
  return null;
}
