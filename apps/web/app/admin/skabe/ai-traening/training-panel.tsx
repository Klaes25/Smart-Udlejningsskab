"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { Panel } from "../../../../components/ui";

const endpoint = "/api/admin/ai-traening";
type Session = { id: string; label: string; createdAt: string; completedAt: string | null };
type Photo = { id: string; sessionId: string; status: "pending" | "ready" | "saved" | "failed"; capturedAt: string | null;
  failure: "busy" | "camera" | "storage" | "timeout" | "invalid" | null };
type Overview = { sessions: Session[]; photos: Photo[] };
const date = (value: string) => new Date(value).toLocaleString("da-DK");
const name = (label: string) => label === "tom" ? "Tomt skab (tom)" : label;
const warning = {
  busy: "Kameraet er optaget af afleveringskontrol. Prøv igen om lidt.",
  camera: "Kameraet kunne ikke tage et billede. Kontrollér kameratjenesten på Pi’en.",
  storage: "Der er ikke plads til billedet. Slet billeder, I ikke længere skal bruge.",
  timeout: "Optagelsen udløb. Kontrollér Pi-forbindelsen, eller tag billedet igen.",
  invalid: "Billedet eller dets tidsstempel kunne ikke godkendes. Kontrollér Pi’ens ur.",
};

async function readJson<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Anmodningen mislykkedes.");
  return data as T;
}

export function TrainingPanel({ cabinets }: { cabinets: { id: string; name: string }[] }) {
  const [cabinetId, setCabinetId] = useState(cabinets[0]?.id ?? "");
  return <>
    <Panel title="Vælg skab">
      {cabinets.length ? <div className="equipment-form"><label>Skab{" "}
        <select value={cabinetId} onChange={(e) => setCabinetId(e.target.value)}>
          {cabinets.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label></div> : <p className="equipment-form">Ingen skabe har et konfigureret Pi-login.</p>}
    </Panel>
    {cabinetId && <CabinetDataset key={cabinetId} cabinetId={cabinetId} />}
  </>;
}

function CabinetDataset({ cabinetId }: { cabinetId: string }) {
  const [overview, setOverview] = useState<Overview>({ sessions: [], photos: [] });
  const [selected, select] = useState("");
  const [choice, setChoice] = useState("tom");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const retryId = useRef<{ sessionId: string; id: string } | null>(null);
  const order = useRef(0);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const n = ++order.current;
    const updated = await readJson<Overview>(await fetch(`${endpoint}?cabinet=${cabinetId}`, { signal, cache: "no-store" }));
    if (n === order.current) {
      setOverview(updated);
      setLoaded(true);
    }
  }, [cabinetId]);

  const pending = overview.photos.some((p) => p.status === "pending");
  useEffect(() => {
    const controller = new AbortController();
    const update = () => { void refresh(controller.signal).catch((e: unknown) => {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Skabet kunne ikke indlæses.");
    }); };
    update();
    const timer = pending ? window.setInterval(update, 1600) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [pending, refresh]);

  const session = overview.sessions.find((s) => s.id === selected);
  const photos = overview.photos.filter((p) => p.sessionId === selected);
  const active = photos.find((p) => p.status === "pending" || p.status === "ready");
  const otherActive = overview.photos.find((p) => p.sessionId !== selected && (p.status === "pending" || p.status === "ready"));
  const labels = [...new Set(["tom", ...overview.sessions.map((s) => s.label)])].sort();
  const saved = overview.photos.filter((p) => p.status === "saved");
  const counters = labels.map((label) => {
    const matching = overview.sessions.filter((s) => s.label === label);
    const ids = new Set(matching.map((s) => s.id));
    const withPhotos = new Set(saved.filter((p) => ids.has(p.sessionId)).map((p) => p.sessionId));
    return { label, count: saved.filter((p) => ids.has(p.sessionId)).length,
      completed: matching.filter((s) => s.completedAt && withPhotos.has(s.id)).length };
  });
  const canExport = counters.find((c) => c.label === "tom")!.completed >= 3 &&
    counters.filter((c) => c.completed >= 3).length >= 2 && counters.every((c) => c.completed === 0 || c.completed >= 3);

  const post = async (data: Record<string, string>) => readJson<{ id: string }>(await fetch(endpoint, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }));
  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : "Handlingen mislykkedes."); }
    finally { setBusy(false); }
  }
  async function capture(sessionId: string) {
    if (retryId.current?.sessionId !== sessionId) retryId.current = { sessionId, id: crypto.randomUUID() };
    await post({ action: "capture", sessionId, photoId: retryId.current.id });
    retryId.current = null;
  }
  async function download(mode: "1" | "raw") {
    const response = await fetch(`${endpoint}?cabinet=${cabinetId}&export=${mode}`, { cache: "no-store" });
    if (!response.ok) await readJson(response);
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = mode === "raw" ? "udlaansskab-billeder.zip" : "udlaansskab-dataset.zip";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <>
    {error && <p role="alert">{error}</p>}
    <Panel title="Optagelsessessioner">
      <div className="equipment-form form-stack">
        <p>Brug én varetype pr. session. Flyt varen eller varier lyset mellem sessionerne, så datasættet ikke består af næsten ens billeder.</p>
        <form className="form-stack" onSubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            const result = await post({ action: "start", cabinetId, label: choice === ":new" ? custom : choice });
            select(result.id);
            setCustom("");
          });
        }}>
          <label>Varetype{" "}<select value={choice} onChange={(event) => setChoice(event.target.value)}>
            {labels.map((label) => <option value={label} key={label}>{name(label)}</option>)}
            <option value=":new">Ny varetype …</option>
          </select></label>
          {choice === ":new" && <label>AI-klasse{" "}
            <input maxLength={64} pattern="[a-z0-9][a-z0-9_\\-]{0,63}" value={custom} required placeholder="fx usb_stik"
              onChange={(event) => setCustom(event.target.value)} />
          </label>}
          <button type="submit" className="button primary-button" disabled={busy || !loaded}>Start session</button>
        </form>
        <label>Session{" "}<select value={selected} onChange={(e) => select(e.target.value)}>
          <option value="">Vælg en session</option>
          {overview.sessions.map((s) => <option value={s.id} key={s.id}>{name(s.label)} · {date(s.createdAt)} · {
            s.completedAt ? "afsluttet" : "åben"}</option>)}
        </select></label>
        {otherActive && <p>En anden session har en aktiv optagelse.{" "}
          <button type="button" className="text-link" onClick={() => select(otherActive.sessionId)}>Vis session</button></p>}
      </div>
    </Panel>
    {session && <Panel title={`Optagelse · ${name(session.label)}`}>
      <div className="equipment-form form-stack">
        {!session.completedAt && <>
          <p>Placér varen, og hold personer og uvedkommende materiale ude af billedet. Kameraet tager ét stillbillede. Afleveringskontrol har forrang.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="button primary-button" disabled={busy || !!active || !!otherActive}
              onClick={() => void perform(() => capture(session.id))}>Tag træningsfoto</button>
            <button type="button" className="button outline-button" disabled={busy || !!active || !photos.some((p) => p.status === "saved")}
              onClick={() => void perform(async () => { await post({ action: "complete", sessionId: session.id }); })}>Afslut session</button>
          </div>
        </>}
        {!active && !photos.some((p) => p.status === "saved") && <button type="button" className="button outline-button"
          disabled={busy} onClick={() => void perform(async () => { await post({ action: "removeSession", sessionId: session.id });
            select(""); })}>Slet tom session</button>}
        {active?.status === "pending" && <div role="status">Afventer kamera …
          {" "}<button type="button" className="text-link" disabled={busy}
            onClick={() => void perform(async () => { await post({ action: "discard", photoId: active.id }); })}>Annullér optagelse</button>
        </div>}
        {active?.status === "ready" && <>
          <Image unoptimized src={`${endpoint}?photo=${active.id}`} width={640} height={480} className="h-auto max-w-full" alt="Forhåndsvisning af træningsfoto" />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="button primary-button" disabled={busy}
              onClick={() => void perform(async () => { await post({ action: "save", photoId: active.id }); })}>Gem</button>
            <button type="button" className="button outline-button" disabled={busy}
              onClick={() => void perform(async () => { await post({ action: "discard", photoId: active.id }); await capture(session.id); })}>Tag om</button>
            <button type="button" className="button outline-button" disabled={busy}
              onClick={() => void perform(async () => { await post({ action: "discard", photoId: active.id }); })}>Slet</button>
          </div>
        </>}
        {!active && photos[0]?.status === "failed" && photos[0].failure && <p role="status">{warning[photos[0].failure]}</p>}
        {photos.some((p) => p.status === "saved") && <ul>
          {photos.filter((p) => p.status === "saved").map((p) => <li className="flex flex-wrap gap-2 items-center" key={p.id}>
            <a className="text-link" href={`${endpoint}?photo=${p.id}`} target="_blank" rel="noreferrer">Gemt foto · {p.capturedAt ? date(p.capturedAt) : p.id}</a>
            <button type="button" className="button outline-button" disabled={busy}
              onClick={() => { if (window.confirm("Vil du slette dette gemte træningsfoto?")) {
                void perform(async () => { await post({ action: "discard", photoId: p.id }); });
              } }}>Slet gemt foto</button>
          </li>)}
        </ul>}
      </div>
    </Panel>}
    <Panel title="Datasæt">
      <div className="equipment-form form-stack">
        <ul>{counters.map((c) => <li key={c.label}>{name(c.label)}: {c.count} gemte billeder · {c.completed} afsluttede sessioner med billeder</li>)}</ul>
        <button type="button" className="button outline-button" disabled={busy || !saved.length}
          onClick={() => void perform(() => download("raw"))}>Hent gemte billeder som ZIP</button>
        <p>Billed-ZIP’en indeholder også gemte billeder fra åbne sessioner, uden opdeling i træning, validering og test.</p>
        <p>Et opdelt datasæt kræver tomt skab og mindst én varetype, hver med mindst tre afsluttede sessioner med billeder.
          Afsluttede sessioner fordeles samlet mellem træning, validering og test.</p>
        <button type="button" className="button primary-button" disabled={busy || !canExport} onClick={() => void perform(() => download("1"))}>Hent datasæt som ZIP</button>
      </div>
    </Panel>
  </>;
}
