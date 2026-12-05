"use client";

import type { ReactNode } from "react";
import { useActionState, useEffect, useState } from "react";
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

export function RefreshRfidJob({ seconds }: { seconds: number }) {
  const router = useRouter();
  const [remaining, setRemaining] = useState(seconds);

  useEffect(() => {
    const deadline = performance.now() + seconds * 1_000;
    const countdown = window.setInterval(() => {
      setRemaining(Math.max(0, Math.ceil((deadline - performance.now()) / 1_000)));
    }, 250);
    return () => window.clearInterval(countdown);
  }, [seconds]);

  useEffect(() => {
    const refresh = window.setInterval(() => router.refresh(), 2_000);
    return () => window.clearInterval(refresh);
  }, [router]);

  return <p role="timer">Tid tilbage: {remaining} sek.</p>;
}
