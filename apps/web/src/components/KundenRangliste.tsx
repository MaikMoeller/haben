import { formatEuro, formatPercent, KUNDEN_STATUS_LABEL, type KundenStatus } from "@haben/core";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { formatDate } from "../lib/format.ts";
import { ersteRichtung, type KundenSpalte, type KundenSuche, type KundenZahl } from "../lib/kunden-auswahl.ts";
import { siehtSeite } from "../lib/rollen.ts";
import type { KundenZeile } from "../server/modules/auswertungen/index.ts";
import { ScrollBox } from "./ScrollTable.tsx";
import { Status, type StatusTone } from "./Status.tsx";

const TON: Record<KundenStatus, StatusTone> = { neu: "info", aktiv: "ok", wiederkehrend: "ok", eingeschlafen: "warn" };

export const tageText = (tage: number) => `${tage} ${Math.abs(tage) === 1 ? "Tag" : "Tage"}`;

const richtungText = (dir: "auf" | "ab") => (dir === "ab" ? "absteigend" : "aufsteigend");

/**
 * Spaltenkopf, der sortiert; der zweite Klick dreht die Richtung. Den Pfeil trägt wie in der Bank nur die sortierte Spalte,
 * sonst wäre die Tabelle zu breit. `aria-sort` geht hier, weil es eine echte Tabelle ist
 */
function SortierKopf({ spalte, suche, children }: { spalte: KundenSpalte; suche: KundenSuche; children: string }) {
  const { sort = "umsatz", dir = ersteRichtung(sort) } = suche;
  const aktiv = sort === spalte;
  const naechste = !aktiv ? ersteRichtung(spalte) : dir === "auf" ? "ab" : "auf";
  const zahl = spalte !== "name" && spalte !== "status";
  return (
    <th scope="col" className={zahl ? "num" : undefined} aria-sort={aktiv ? (dir === "auf" ? "ascending" : "descending") : undefined}>
      <Link
        from="/auswertungen/kunden"
        to="/auswertungen/kunden"
        search={(prev) => ({ ...prev, sort: spalte, dir: naechste })}
        resetScroll={false}
        className={`sort-head${zahl ? " num" : ""}${aktiv ? " aktiv" : ""}`}
      >
        {children}
        {aktiv && <span aria-hidden="true">{dir === "auf" ? "\u2191" : "\u2193"}</span>}
        <span className="visually-hidden">{` ${richtungText(naechste)} sortieren`}</span>
      </Link>
    </th>
  );
}

/** Eine Zahl, die ihre Rechnungen unter der Tabelle öffnet; der zweite Klick schließt sie. Ohne Rechnungen (`leer`) nur Text */
export function ZahlLink({ kunde, zahl, suche, leer, children }: { kunde: string; zahl: KundenZahl; suche: KundenSuche; leer: boolean; children: ReactNode }) {
  if (leer) return children;
  const offen = suche.kunde === kunde && suche.zahl === zahl;
  return (
    <Link
      from="/auswertungen/kunden"
      to="/auswertungen/kunden"
      search={(prev) => ({ ...prev, kunde: offen ? undefined : kunde, zahl: offen ? undefined : zahl })}
      hash={offen ? undefined : "details"}
      activeOptions={{ explicitUndefined: true }}
      aria-expanded={offen}
    >
      {children}
    </Link>
  );
}

function Zeile({ z, suche, rolle }: { z: KundenZeile; suche: KundenSuche; rolle: string }) {
  const zahl = (art: KundenZahl, leer: boolean, text: ReactNode) => (
    <td className="num">
      <ZahlLink kunde={z.contactId} zahl={art} suche={suche} leer={leer}>
        {text}
      </ZahlLink>
    </td>
  );
  return (
    <tr>
      <th scope="row">
        {siehtSeite(rolle, `/kontakte/${z.contactId}`) ? (
          <Link to="/kontakte/$id" params={{ id: z.contactId }}>
            {z.name}
          </Link>
        ) : (
          z.name
        )}
      </th>
      {/* Heben sich Rechnung und Storno auf, steht dort 0,00 €, dahinter stehen trotzdem Rechnungen */}
      {zahl("umsatz", z.netto === 0 && z.anzahlRechnungen === 0, formatEuro(z.netto))}
      <td className="num">{formatPercent(z.anteilBp)}</td>
      {zahl("vorjahr", z.vorjahrBelege === 0, formatEuro(z.vorjahrNetto))}
      {zahl("rechnungen", z.anzahlRechnungen === 0, z.anzahlRechnungen)}
      {zahl("zahlung", !z.dauer, z.dauer ? tageText(z.dauer.durchschnittBisZahlung) : "–")}
      {zahl("zahlung", !z.dauer, z.dauer ? tageText(z.dauer.durchschnittUeberFaelligkeit) : "–")}
      {zahl("zahlung", !z.dauer, z.dauer ? formatPercent(z.dauer.puenktlichBp) : "–")}
      {zahl("mahnungen", z.mahnungen === 0, z.mahnungen)}
      {zahl("ausgebucht", z.ausgebucht.anzahl === 0, z.ausgebucht.anzahl > 0 ? `${z.ausgebucht.anzahl} · ${formatEuro(z.ausgebucht.betrag)}` : "–")}
      <td>
        <Status tone={TON[z.status]} detail={z.letzteRechnung && `zuletzt ${formatDate(z.letzteRechnung)}`}>
          {KUNDEN_STATUS_LABEL[z.status]}
        </Status>
      </td>
    </tr>
  );
}

/** Rangliste der Kunden (#1384, #3181), schon gefiltert und sortiert (`gezeigteKunden`) */
export function KundenRangliste({ zeilen, suche, rolle }: { zeilen: readonly KundenZeile[]; suche: KundenSuche; rolle: string }) {
  const kopf = (spalte: KundenSpalte, text: string) => (
    <SortierKopf spalte={spalte} suche={suche}>
      {text}
    </SortierKopf>
  );
  return (
    <ScrollBox label="Tabelle der Rangliste">
      <table className="report-table kunden-tabelle" aria-labelledby="kunden-rangliste">
        <thead>
          <tr>
            {kopf("name", "Kunde")}
            {kopf("umsatz", "Umsatz netto")}
            <th scope="col" className="num">
              Anteil
            </th>
            {kopf("vorjahr", "Vorjahres\u00adzeitraum")}
            {kopf("rechnungen", "Rechnungen")}
            {kopf("zahlung", "Zahlung nach")}
            {kopf("ueber", "Über Fälligkeit")}
            {kopf("puenktlich", "Pünktlich")}
            {kopf("mahnungen", "Mahnungen")}
            {kopf("ausgebucht", "Ausgebucht")}
            {kopf("status", "Status")}
          </tr>
        </thead>
        <tbody>
          {zeilen.map((z) => (
            <Zeile key={z.contactId} z={z} suche={suche} rolle={rolle} />
          ))}
        </tbody>
      </table>
    </ScrollBox>
  );
}
