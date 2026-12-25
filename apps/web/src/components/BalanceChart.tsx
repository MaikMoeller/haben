import { MONTHS, addDays, formatEuro } from "@haben/core";
import { useState, type PointerEvent } from "react";
import { euroAxis, niceTicks, useChartWidth } from "../lib/chart.ts";
import { formatDate } from "../lib/format.ts";

const H = 200;
const M = { top: 12, right: 12, bottom: 24, left: 72 };
const PLOT_H = H - M.top - M.bottom;
const MONTHS_SHORT = MONTHS.map((m) => m.slice(0, 3));

export interface BalancePoint {
  date: string;
  /** Saldo nach der Buchung, aus Sicht des Kontos (Erlöse positiv) */
  value: number;
  label: string;
}

const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;

/** Monatsanfänge im sichtbaren Zeitraum, immer in UTC. */
export function monthTicks(from: string, to: string): { iso: string; label: string }[] {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  // Kein Buchungsjahr: Monatsachse des Diagramms
  const month = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + (start.getUTCDate() === 1 ? 0 : 1), 1));
  const ticks: { iso: string; label: string }[] = [];

  while (month < end) {
    ticks.push({ iso: month.toISOString().slice(0, 10), label: MONTHS_SHORT[month.getUTCMonth()]! });
    month.setUTCMonth(month.getUTCMonth() + 1);
  }

  return ticks;
}

/** Beschriftung der Zeitachse: die Monatsanfänge; beginnt im Zeitraum kein Monat, je Woche das Datum */
export function zeitTicks(from: string, to: string): { iso: string; label: string }[] {
  const monate = monthTicks(from, to);
  if (monate.length > 0) return monate;
  return Array.from({ length: Math.ceil((day(to) - day(from)) / 7) }, (_, i) => {
    const iso = addDays(from, i * 7);
    return { iso, label: formatDate(iso).slice(0, 6) };
  });
}

interface Ecke {
  x: number;
  y: number;
}
interface Flaeche {
  /** Breite des Diagramms */
  W: number;
  x: (iso: string) => number;
  y: (wert: number) => number;
}

/** Ecken der Stufenlinie: Zwischen zwei Buchungen bleibt der Saldo gleich, bis zum rechten Rand */
function treppe(start: number, points: readonly BalancePoint[], { W, x, y }: Flaeche): Ecke[] {
  const stufen = points.flatMap((p, i) => [
    { x: x(p.date), y: y(points[i - 1]?.value ?? start) },
    { x: x(p.date), y: y(p.value) },
  ]);
  return [{ x: M.left, y: y(start) }, ...stufen, { x: W - M.right, y: y(points.at(-1)?.value ?? start) }];
}

const pfad = (ecken: readonly Ecke[]) => `M${ecken.map((e) => `${e.x},${e.y}`).join("L")}`;

/** Saldo für Markierung und Tooltip: der ersten Buchung an diesem Tag, ohne Buchung der letzte davor */
export const standAm = (start: number, points: readonly BalancePoint[], date: string) =>
  (points.find((p) => p.date === date) ?? points.findLast((p) => p.date < date))?.value ?? start;

/** Beschriftung der Grenze in .tick (12 px): grob 7 px je Zeichen, 4 px Abstand zur Linie, das Band ist so hoch wie der Text samt Abstand */
const LABEL_ZEICHEN = 7;
const LABEL_ABSTAND = 4;
const LABEL_BAND = 14;

/**
 * Wohin die Beschriftung der Grenze kommt (#1381): über die Linie, außer die Kurve verläuft im x-Bereich der Beschriftung
 * (von bis bis) im Band direkt darüber und lässt das Band darunter frei; belegt sie beide, bleibt sie oben. kurven sind die
 * Ecken je Kurve (nur waagrechte und senkrechte Strecken), linie die y-Koordinate der Grenze; y wächst nach unten. Es zählen
 * die waagrechten Strecken: Eine senkrechte Stufe kreuzt den Text nur auf zwei Pixeln und bleibt neben ihm sichtbar.
 */
export function grenzeLabelSeite(kurven: readonly (readonly Ecke[])[], von: number, bis: number, linie: number): "oben" | "unten" {
  const stand = kurven.flatMap((stufen) =>
    stufen
      .slice(1)
      .filter((p, i) => p.y === stufen[i]!.y && Math.max(p.x, stufen[i]!.x) >= von && Math.min(p.x, stufen[i]!.x) <= bis)
      .map((p) => p.y),
  );
  const oben = stand.some((y) => y < linie && y >= linie - LABEL_BAND);
  const unten = stand.some((y) => y > linie && y <= linie + LABEL_BAND);
  return oben && !unten ? "unten" : "oben";
}

/** Zweite Kurve mit demselben Start, etwa das Szenario der Liquiditätsvorschau (#2539); `name` und `basis` benennen beide in Legende und Tooltip */
export interface Vergleichskurve {
  points: BalancePoint[];
  name: string;
  basis: string;
}

/**
 * Saldoverlauf eines Kontos als Stufenlinie: zwischen zwei Buchungen bleibt der Saldo gleich.
 * Eine Reihe braucht keine Legende; Titel und Tabelle darunter benennen sie. `grenze` zeichnet einen Wert als gestrichelte
 * Linie mit Beschriftung, etwa den Mindestbestand der Liquiditätsvorschau (#1381). `vergleich` zeichnet eine zweite Kurve,
 * breiter und unter der ersten: Wo beide gleich verlaufen, bleiben beide zu sehen, auch ohne Farbe.
 */
export function BalanceChart({
  from,
  to,
  start,
  points,
  title,
  grenze,
  vergleich,
}: {
  from: string;
  to: string;
  start: number;
  points: BalancePoint[];
  title: string;
  grenze?: { value: number; label: string };
  vergleich?: Vergleichskurve | undefined;
}) {
  const [active, setActive] = useState<string | null>(null);
  const [chartRef, W] = useChartWidth();
  const first = day(from);
  const last = Math.max(day(to) - 1, first + 1);
  const alle = [...points, ...(vergleich?.points ?? [])];
  const values = [start, ...alle.map((p) => p.value), ...(grenze ? [grenze.value] : [])];
  const ticks = niceTicks(Math.min(0, ...values), Math.max(0, ...values));
  const lo = ticks[0]!;
  const hi = ticks[ticks.length - 1]!;
  const flaeche: Flaeche = {
    W,
    x: (iso) => M.left + ((day(iso) - first) / (last - first)) * (W - M.left - M.right),
    y: (v) => M.top + PLOT_H - ((v - lo) / (hi - lo)) * PLOT_H,
  };
  const { x, y } = flaeche;
  const kurve = treppe(start, points, flaeche);
  const zweite = vergleich ? treppe(start, vergleich.points, flaeche) : null;
  const ende = (p: readonly BalancePoint[]) => formatEuro(p.at(-1)?.value ?? start);

  function onMove(event: PointerEvent<SVGSVGElement>) {
    if (alle.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * W;
    const abstand = (p: BalancePoint) => Math.abs(x(p.date) - px);
    setActive(alle.reduce((best, p) => (abstand(p) < abstand(best) ? p : best)).date);
  }

  return (
    <div className="chart" ref={chartRef} onPointerLeave={() => setActive(null)}>
      {vergleich && (
        <ul className="chart-legend saldo-legende" aria-label="Legende">
          <li>
            <span className="tt-key tt-in" aria-hidden="true" /> {vergleich.basis}
          </li>
          <li>
            <span className="tt-key tt-vergleich" aria-hidden="true" /> {vergleich.name}
          </li>
        </ul>
      )}
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${title}: Saldo von ${formatEuro(start)} auf ${ende(points)}${vergleich ? `, ${vergleich.name} auf ${ende(vergleich.points)}` : ""}${grenze ? `, ${grenze.label} ${formatEuro(grenze.value)}` : ""}`}
        onPointerMove={onMove}
      >
        <Achsen ticks={ticks} months={zeitTicks(from, to)} flaeche={flaeche} />
        {/* Die Linie liegt unter der Kurve, die Beschriftung darüber ohne Rand: Überlappen sich Text und Kurve, bleiben beide sichtbar */}
        {grenze && <line x1={M.left} x2={W - M.right} y1={y(grenze.value)} y2={y(grenze.value)} className="grenze" aria-hidden="true" />}
        {zweite && <path d={pfad(zweite)} className="line-vergleich" />}
        <path d={pfad(kurve)} className="line-series" />
        {grenze && <GrenzeLabel label={grenze.label} linie={y(grenze.value)} rechts={W - M.right} kurven={zweite ? [kurve, zweite] : [kurve]} />}
        {active && (
          <g aria-hidden="true">
            <line x1={x(active)} x2={x(active)} y1={M.top} y2={M.top + PLOT_H} className="crosshair" />
            {vergleich && <circle cx={x(active)} cy={y(standAm(start, vergleich.points, active))} r={6} className="marker marker-vergleich" />}
            <circle cx={x(active)} cy={y(standAm(start, points, active))} r={5} className="marker" />
          </g>
        )}
      </svg>
      {active && <SaldoTooltip date={active} start={start} points={points} vergleich={vergleich} flaeche={flaeche} />}
    </div>
  );
}

/** Waagrechte Linien mit Beträgen und die Monate darunter */
function Achsen({ ticks, months, flaeche: { W, x, y } }: { ticks: number[]; months: ReturnType<typeof monthTicks>; flaeche: Flaeche }) {
  return (
    <g aria-hidden="true">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} className={t === 0 ? "axis-base" : "grid"} />
          <text x={M.left - 8} y={y(t)} dy="0.32em" style={{ textAnchor: "end" }} className="tick">
            {euroAxis.format(t / 100)} €
          </text>
        </g>
      ))}
      {months.length <= 12 &&
        months.map((m, i) =>
          // Schmale Diagramme: nur jeden zweiten Monat beschriften
          i % (W < 520 ? 2 : 1) === 0 ? (
            <text key={m.iso} x={x(m.iso)} y={H - 6} style={{ textAnchor: x(m.iso) > W - M.right - 24 ? "end" : "start" }} className="tick">
              {m.label}
            </text>
          ) : null,
        )}
    </g>
  );
}

function GrenzeLabel({ label, linie, rechts, kurven }: { label: string; linie: number; rechts: number; kurven: Ecke[][] }) {
  // Unter der Linie nur mit Platz im Diagramm: Ganz unten (0 € auf der Nulllinie) stünde sie auf der Achse der Monate
  const unten = linie + LABEL_BAND <= M.top + PLOT_H && grenzeLabelSeite(kurven, rechts - label.length * LABEL_ZEICHEN, rechts, linie) === "unten";
  return (
    <text x={rechts} y={unten ? linie + LABEL_BAND - 1 : linie - LABEL_ABSTAND} style={{ textAnchor: "end" }} className="tick grenze-label" aria-hidden="true">
      {label}
    </text>
  );
}

function SaldoTooltip({
  date,
  start,
  points,
  vergleich,
  flaeche: { W, x },
}: {
  date: string;
  start: number;
  points: BalancePoint[];
  vergleich: Vergleichskurve | undefined;
  flaeche: Flaeche;
}) {
  const textAm = (p: BalancePoint[] = []) => p.find((e) => e.date === date)?.label;
  const text = textAm(points);
  const andererText = textAm(vergleich?.points);
  return (
    <div
      className="chart-tooltip"
      role="presentation"
      style={{
        left: `${(x(date) / W) * 100}%`,
        transform: x(date) < W * 0.2 ? "translateX(-10%)" : x(date) > W * 0.8 ? "translateX(-90%)" : "translateX(-50%)",
      }}
    >
      <div className="tt-title">{formatDate(date)}</div>
      <div className="tt-row">
        {vergleich && <span className="tt-key tt-in" />}
        <strong>{formatEuro(standAm(start, points, date))}</strong>
        <span className="muted">{vergleich?.basis ?? "Saldo"}</span>
      </div>
      {vergleich && (
        <div className="tt-row">
          <span className="tt-key tt-vergleich" />
          <strong>{formatEuro(standAm(start, vergleich.points, date))}</strong>
          <span className="muted">{vergleich.name}</span>
        </div>
      )}
      {text !== undefined && <div className="small muted tt-text">{text}</div>}
      {vergleich && andererText !== undefined && andererText !== text && (
        <div className="small muted tt-text">
          {vergleich.name}: {andererText}
        </div>
      )}
    </div>
  );
}
