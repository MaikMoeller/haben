import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { BelegFilter } from "../lib/belegliste.ts";
import { zaehlerText } from "./ListenFilter.tsx";

const FILTER: { filter: BelegFilter; label: string }[] = [
  { filter: "alle", label: "Alle" },
  { filter: "pruefen", label: "Zu prüfen" },
  { filter: "kein-beleg", label: "Kein Beleg" },
  { filter: "in-vorlage", label: "In Vorlage" },
  { filter: "abgelegt", label: "Abgelegt" },
  { filter: "gebucht", label: "Gebucht" },
  { filter: "weiterberechnung-offen", label: "Abzurechnen" },
  { filter: "unvollstaendig", label: "Offen im Zeitraum" },
];

/** Name des Filters wie auf dem Chip */
export const filterName = (filter: BelegFilter) => FILTER.find((f) => f.filter === filter)?.label ?? "";

/**
 * Zähler der Filterleiste: „6 Belege“, gefiltert „2 von 6 Belegen“. Ohne gewählte Spalte trägt kein Spaltenkopf einen
 * Pfeil, dann nennt er auch die Reihenfolge (#2117).
 */
export function belegZaehler(gezeigt: number, gesamt: number, sortiert: boolean): string {
  const zahl = zaehlerText(gezeigt, gesamt, ["Beleg", "Belege", "Belegen"]);
  return sortiert ? zahl : `${zahl}, zuletzt hochgeladen zuerst`;
}

/**
 * Chips in der Filterleiste; Suche und Sortierung bleiben beim Wechsel in der Adresse. „Kein Beleg“, „In Vorlage“,
 * „Abgelegt“ und „Abzurechnen“ nur, solange es solche gibt oder der Filter gewählt ist (#2353, #3298, #1519)
 */
export function BelegFilterChips({
  openCount,
  keinBelegCount,
  inVorlageCount = 0,
  abgelegtCount = 0,
  rechargeCount = 0,
  filter,
}: {
  openCount: number;
  keinBelegCount: number;
  inVorlageCount?: number;
  abgelegtCount?: number;
  rechargeCount?: number;
  filter: BelegFilter | undefined;
}) {
  const zahl: Partial<Record<BelegFilter, number>> = {
    pruefen: openCount,
    "kein-beleg": keinBelegCount,
    "in-vorlage": inVorlageCount,
    abgelegt: abgelegtCount,
    "weiterberechnung-offen": rechargeCount,
  };
  const nurMitTreffern = new Set<BelegFilter>(["kein-beleg", "in-vorlage", "abgelegt", "weiterberechnung-offen"]);
  const nurGewaehlt = new Set<BelegFilter>(["unvollstaendig"]);
  const sichtbar = FILTER.filter((f) => f.filter === filter || (!nurGewaehlt.has(f.filter) && (!nurMitTreffern.has(f.filter) || (zahl[f.filter] ?? 0) > 0)));
  return (
    <nav aria-label="Filter" className="chip-row">
      {sichtbar.map((f) => (
        <Link
          key={f.label}
          to="/belege"
          search={(prev: Record<string, unknown>) => ({ ...prev, status: f.filter }) as { status?: BelegFilter }}
          activeOptions={{ exact: true }}
          className="chip"
        >
          {zahl[f.filter] !== undefined ? `${f.label} · ${zahl[f.filter]}` : f.label}
        </Link>
      ))}
    </nav>
  );
}

/** Der Satz der leeren Liste; ohne Aussage über die Auslesung, die hängt davon ab, ob eine KI eingerichtet ist */
export function leerSatz(filter: BelegFilter | undefined, inhaber: boolean): string {
  if (filter === "pruefen") return "Alles geprüft. Kein Beleg wartet auf dich.";
  if (filter === "kein-beleg") return "Kein Dokument ist als „Kein Beleg?“ markiert.";
  if (filter === "in-vorlage") return "Kein Beleg ist in eine Vorlage übernommen.";
  if (filter === "abgelegt") return "Kein Beleg ist als „kein Buchungsbeleg“ abgelegt.";
  if (filter === "gebucht") return "Noch kein Beleg gebucht. Gebucht wird, sobald du einen Beleg prüfst und bestätigst.";
  if (filter === "weiterberechnung-offen") return "Keine Weiterberechnung wartet auf eine Rechnung.";
  if (filter === "unvollstaendig") return "Kein offener Beleg in diesem Zeitraum.";
  if (!inhaber) return "Noch keine Belege.";
  return "Noch keine Belege. Lege den ersten oben ab, zum Beispiel die PDF einer Stromrechnung oder ein Foto vom Tankbeleg. Danach prüfst du die Angaben und buchst den Beleg.";
}

/** Leere Liste: der erste Schritt mit Beispiel und der zweite Weg (Postfach); mit Filter der Satz zum Filter und „Filter zurücksetzen“ */
export function BelegeLeer({
  filter,
  inhaber,
  hatPostfach,
  zuruecksetzen,
}: {
  filter: BelegFilter | undefined;
  inhaber: boolean;
  hatPostfach: boolean;
  zuruecksetzen?: ReactNode;
}) {
  return (
    <>
      <p className="muted" style={{ margin: 0 }}>
        {leerSatz(filter, inhaber)}
        {zuruecksetzen && <> {zuruecksetzen}</>}
      </p>
      {!filter && inhaber && !hatPostfach && (
        <div style={{ margin: "12px 0 0" }}>
          <Link to="/einstellungen" search={{ bereich: "email" }} className="btn">
            Postfach für Belege einrichten
          </Link>
          <p className="small muted" style={{ margin: "6px 0 0" }}>
            Dann holt Haben Rechnungen aus deinem E-Mail-Postfach selbst ab.
          </p>
        </div>
      )}
    </>
  );
}
