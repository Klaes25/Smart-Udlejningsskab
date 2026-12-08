"use client";

import { Cpu, DoorClosed, DoorOpen, Droplets, LockKeyhole, Radio, Server, Thermometer } from "lucide-react";
import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { saveCabinetLimits } from "../app/admin/skab-actions";
import type { CabinetMonitor } from "../lib/cabinet-monitoring";
import { periods, type ClimateLimits, type Period } from "../lib/climate";
import { historyResponse, monitoringResponse } from "../lib/monitoring-response";
import { cabinetLabels, formatDate } from "../lib/presentation";
import { ClimateGraph } from "./climate-graph";
import { Badge, Empty } from "./ui";

const endpoint = "/api/admin/skabe";
const tone = { normal: "green", warning: "amber", critical: "red" } as const;
const display = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 1 });
const at = (date: string) => formatDate(new Date(date), true);

export function CabinetMonitoring({ initial }: { initial: CabinetMonitor[] }) {
  const [items, setItems] = useState(initial);
  const [connection, setConnection] = useState<"ok" | "stale" | "denied">("ok");

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let active: AbortController | undefined;
    let stopped = false;
    let delay = 5000;

    function schedule(ms = delay) {
      clearTimeout(timer);
      if (!stopped && !document.hidden) timer = setTimeout(poll, ms);
    }

    async function poll() {
      if (active || stopped || document.hidden) return;
      const request = new AbortController();
      active = request;
      try {
        const response = await fetch(endpoint, { signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]), cache: "no-store" });
        if (request.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setItems([]);
          setConnection("denied");
          stopped = true;
          return;
        }
        if (!response.ok) throw new Error("Overvågning utilgængelig");
        const next = monitoringResponse.parse(await response.json());
        if (!request.signal.aborted) {
          setItems(next);
          setConnection("ok");
          delay = 5000;
        }
      } catch {
        if (!request.signal.aborted) {
          setConnection("stale");
          delay = Math.min(delay * 2, 30_000);
        }
      } finally {
        active = undefined;
        schedule(request.signal.aborted ? 0 : delay);
      }
    }

    function visibility() {
      if (document.hidden) {
        clearTimeout(timer);
        active?.abort();
      } else {
        schedule(0);
      }
    }

    schedule();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      active?.abort();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
    };
  }, []);

  if (connection === "denied") return <p role="status" className="p-4">Sessionen giver ikke længere adgang til skabsovervågning.</p>;
  return <>
    {connection === "stale" && <p role="status" className="border-b border-line p-4 text-sm">
      <Badge tone="amber">Forældet visning</Badge> Forbindelsen til dashboardet er afbrudt. Der forsøges igen automatisk.
    </p>}
    {items.length ? <ul className="divide-y divide-line">{items.map((item) =>
      <CabinetCard key={item.id} item={item} stale={connection === "stale"} />)}</ul>
      : <Empty icon={Server} title="Ingen skabe registreret endnu" />}
  </>;
}

function CabinetCard({ item, stale }: { item: CabinetMonitor; stale: boolean }) {
  const { climate, hardware } = item;
  const [historyOpen, setHistoryOpen] = useState(false);
  const metrics = [
    { label: "Temperatur", icon: Thermometer, reading: climate?.temperature, unit: "°C" },
    { label: "Luftfugtighed", icon: Droplets, reading: climate?.humidity, unit: "%" },
  ];
  const parts = [
    { label: "Låge", icon: hardware.door.label === "Åben" ? DoorOpen : DoorClosed, value: hardware.door },
    { label: "Låsestyring", icon: LockKeyhole, value: stale ? { label: "Ukendt", tone: "amber" as const, detail: "Forældet visning" } : hardware.lockControl },
    { label: "Raspberry Pi", icon: Cpu, value: hardware.pi },
    { label: "ESP32", icon: Radio, value: hardware.esp32 },
  ];
  return <li className="cabinet-card" aria-label={item.name}>
    <header className="flex flex-wrap justify-between gap-3">
      <div className="min-w-0"><h3 className="text-lg font-semibold">{item.name}</h3>
        {item.description && <p className="break-words text-muted">{item.description}</p>}</div>
      <span><Badge>{cabinetLabels[item.status]}</Badge></span>
    </header>
    <dl className="cabinet-climate-grid">
      {metrics.map(({ label, icon: Icon, reading, unit }) =>
        <div key={label} className="cabinet-metric">
          <dt><Icon size={20} aria-hidden="true" />{label}</dt>
          <dd className="mt-1 flex flex-wrap items-center justify-between gap-2">
            {reading ? <>
              <span className="climate-value">{display.format(reading.value)} <small>{unit}</small></span>
              <Badge tone={tone[reading.level]}>{reading.label}</Badge>
              {(stale || climate?.stale) && <Badge tone="amber">Forældet</Badge>}
            </> : <Badge>Ingen data</Badge>}
          </dd>
        </div>)}
    </dl>
    <dl className="cabinet-hardware-grid">{parts.map(({ label, icon: Icon, value }) =>
      <div key={label}><dt><Icon size={18} aria-hidden="true" />{label}</dt>
        <dd className="mt-2"><Badge tone={stale && value.tone !== "neutral" ? "amber" : value.tone}>{value.label}</Badge>
          <span className="mt-1 block text-sm text-muted">{value.detail}</span></dd></div>)}
    </dl>
    <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
      <p>Seneste klimamåling {climate ? at(climate.at) : "· Ingen data"}</p>
      {item.lastObservation && <p>Seneste observation {at(item.lastObservation)}</p>}
      <p>Seneste kontakt med skabet {item.lastContact ? at(item.lastContact) : "· Ingen data"}</p>
    </div>
    <div><Link className="text-link" href={`/admin/skabe/${item.id}/afstemning`}>Afstem skab</Link></div>
    <details className="cabinet-details" onToggle={(event) => setHistoryOpen(event.currentTarget.open)}>
      <summary>Klimahistorik</summary>
      {historyOpen && <History id={item.id} latest={climate?.at} />}
    </details>
    <details className="cabinet-details">
      <summary>Klimagrænser</summary>
      <Limits id={item.id} limits={item.limits} />
    </details>
  </li>;
}

function History({ id, latest }: { id: string; latest?: string }) {
  const [period, setPeriod] = useState<Period>("hour");
  const [result, setResult] = useState<{
    period: Period; data?: ReturnType<typeof historyResponse.parse>; error?: boolean;
  }>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ skab: id, periode: period });
    async function load() {
      try {
        const response = await fetch(`${endpoint}?${params}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]), cache: "no-store",
        });
        if (!response.ok) throw new Error("Klimahistorik utilgængelig");
        const data = historyResponse.parse(await response.json());
        if (!controller.signal.aborted) setResult({ period, data });
      } catch {
        if (!controller.signal.aborted) setResult({ period, error: true });
      }
    }
    void load();
    return () => controller.abort();
  }, [id, period, latest, retry]);

  const data = result?.period === period ? result.data : undefined;
  return <div className="my-3 space-y-3">
    <label className="block max-w-xs font-semibold">Periode
      <select value={period} onChange={(event) => setPeriod(event.currentTarget.value as Period)}>
        {Object.entries(periods).map(([key, option]) => <option key={key} value={key}>{option.label}</option>)}
      </select>
    </label>
    {result?.period === period && result.error
      ? <div role="status">Historikken kunne ikke hentes. <button className="text-link cursor-pointer" onClick={() => {
        setResult(undefined);
        setRetry((value) => value + 1);
      }}>Prøv igen</button></div>
      : data ? <div className="cabinet-climate-grid">
        <ClimateGraph data={data} metric="temperature" label="Temperatur over tid" unit="°C" />
        <ClimateGraph data={data} metric="humidity" label="Luftfugtighed over tid" unit="%" />
      </div> : <p role="status">Henter klimahistorik…</p>}
  </div>;
}

const fields: { key: keyof ClimateLimits; label: string }[] = [
  { key: "tempWarning", label: "Temperaturadvarsel (°C)" },
  { key: "tempCritical", label: "Kritisk temperatur (°C)" },
  { key: "humidityWarning", label: "Luftfugtighedsadvarsel (%)" },
  { key: "humidityCritical", label: "Kritisk luftfugtighed (%)" },
];

function Limits({ id, limits }: { id: string; limits: ClimateLimits }) {
  const [state, action, pending] = useActionState(saveCabinetLimits.bind(null, id), {});
  return <form action={action} className="my-3 space-y-3">
    <p className="text-sm text-muted">Grænserne bruges til informative advarsler. Standardværdierne er foreløbige.</p>
    <div className="cabinet-climate-grid" key={JSON.stringify(state.saved ?? limits)}>
      {fields.map(({ key, label }) => <label key={key} className="font-semibold">{label}
        <input name={key} defaultValue={(state.saved ?? limits)[key]} inputMode="decimal" maxLength={12} required />
      </label>)}
    </div>
    {state.error && <p role="alert">{state.error}</p>}
    {state.saved && <p role="status">Klimagrænserne er gemt.</p>}
    <button className="button outline-button" disabled={pending}>{pending ? "Gemmer…" : "Gem klimagrænser"}</button>
  </form>;
}
