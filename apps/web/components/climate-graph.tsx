import { useId } from "react";
import type { ClimateHistory } from "../lib/cabinet-monitoring";

const number = new Intl.NumberFormat("da-DK", { maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat("da-DK", { timeStyle: "short", timeZone: "Europe/Copenhagen" });
const date = new Intl.DateTimeFormat("da-DK", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Copenhagen" });

export function ClimateGraph({ data, metric, label, unit }: {
  data: ClimateHistory; metric: "temperature" | "humidity"; label: string; unit: string;
}) {
  const id = useId();
  const stats = data[metric];
  if (!stats) return <figure className="climate-figure"><figcaption>{label}</figcaption>
    <p className="text-sm text-muted">Ingen målinger i perioden.</p></figure>;

  const lower = Math.floor(stats.min - 1);
  const upper = Math.ceil(stats.max + 1);
  const x = (at: number) => 38 + (Math.max(data.start, Math.min(at, data.end)) - data.start) * 310 / (data.end - data.start);
  const y = (value: number) => 112 - (value - lower) * 100 / (upper - lower);
  const groups: { at: number; value: number }[][] = [];
  for (const point of data.points) {
    const value = { at: point.at, value: point[metric] };
    const previous = groups.at(-1);
    if (previous && point.at - previous.at(-1)!.at === data.bucketMs) previous.push(value);
    else groups.push([value]);
  }
  const formatTime = data.end - data.start <= 3_600_000 ? time : date;
  return <figure className="climate-figure">
    <figcaption id={id}>{label}</figcaption>
    <svg viewBox="0 0 360 142" role="img" aria-labelledby={id} className="climate-chart">
      <desc>Gennemsnit pr. tidsinterval. Huller viser perioder uden målinger. Lodret akse i {unit}.</desc>
      {[upper, (upper + lower) / 2, lower].map((value) => <g key={value}>
        <line x1="38" x2="348" y1={y(value)} y2={y(value)} className="chart-gridline" />
        <text x="32" y={y(value) + 4} textAnchor="end">{number.format(value)}</text>
      </g>)}
      <text x="38" y="133">{formatTime.format(data.start)}</text>
      <text x="348" y="133" textAnchor="end">{formatTime.format(data.end)}</text>
      {groups.map((group) => group.length === 1
        ? <circle key={group[0].at} cx={x(group[0].at)} cy={y(group[0].value)} r="3" className="chart-dot" />
        : <polyline key={group[0].at} points={group.map((p) => `${x(p.at)},${y(p.value)}`).join(" ")} className="chart-line" />)}
    </svg>
    <dl className="chart-stats">
      {[["Minimum", stats.min], ["Maksimum", stats.max], ["Gennemsnit", stats.avg]].map(([name, value]) =>
        <div key={name}><dt>{name}</dt><dd>{number.format(Number(value))} {unit}</dd></div>)}
    </dl>
  </figure>;
}
