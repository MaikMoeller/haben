import { type Beitragsnachweis, beitragsnachweis, type DeuevMeldung, meldungen, monatsgrenzen, monatsname, type SvPerson } from "@haben/core";
import { db, type Db, type Tx } from "../../db/index.ts";
import type { SvPortalWert } from "../../db/schema.ts";
import { type SvLohnDaten, svLohnDaten } from "../lohn/index.ts";
import { loadCompany } from "../stammdaten/index.ts";

/*
 * Ausfüllliste für das SV-Meldeportal (docs/lohn-plan.md, PR 6): je Monat die Beitragsnachweise je Einzugsstelle und je
 * Person die DEÜV-Meldungen, gerechnet in @haben/core aus den festgeschriebenen Abrechnungen und den Stammdaten.
 * Gelesen wird nur; geschrieben werden allein die Vermerke (vermerke.ts).
 */

export interface ListenDaten extends SvLohnDaten {
  steuernummer: string;
}

export async function listenDaten(q: Db | Tx = db): Promise<ListenDaten> {
  const [lohn, company] = await Promise.all([svLohnDaten(q), loadCompany(q)]);
  return { ...lohn, steuernummer: company.steuernummer };
}

const imMonat = (p: SvPerson, jahr: number, monat: number) => {
  const { erster, letzter } = monatsgrenzen(jahr, monat);
  return p.lohn.eintritt <= letzter && (p.lohn.austritt === null || p.lohn.austritt >= erster);
};

const nameVon = (p: SvPerson) => `${p.vorname} ${p.nachname}`;

/** Ein Nachweis für die Minijob-Zentrale, auch wenn noch Abrechnungen fehlen. */
export function beitragsnachweiseImMonat(d: ListenDaten, jahr: number, monat: number): Beitragsnachweis[] {
  // Bei einem Wechsel der Beschäftigungsart zählt im abgerechneten Monat allein der damalige Stand.
  const imLauf = d.abrechnungen.filter((a) => a.jahr === jahr && a.monat === monat);
  const abgerechnet = new Set(imLauf.map((a) => a.employeeId));
  const abrechnungen = imLauf.filter((a) => a.person.lohn.art === "minijob");
  const ohneAbrechnung = d.mitarbeiter
    .filter((m) => m.person.lohn.art === "minijob" && imMonat(m.person, jahr, monat) && !abgerechnet.has(m.id))
    .map((m) => nameVon(m.person));
  if (!abrechnungen.length && !ohneAbrechnung.length) return [];
  return [beitragsnachweis({ jahr, monat, abrechnungen, ohneAbrechnung, steuernummer: d.steuernummer })];
}

export const beitragsnachweisTitel = (b: Beitragsnachweis): string => `Beitragsnachweis ${monatsname(b.jahr, b.monat)} · ${b.einzugsstelle.name}`;

/** Alle DEÜV-Meldungen bis zum Jahr, je Minijob */
export function alleMeldungen(d: ListenDaten, bisJahr: number): (DeuevMeldung & { employeeId: string })[] {
  return d.mitarbeiter.flatMap((m) =>
    meldungen(
      {
        employeeId: m.id,
        person: m.person,
        abrechnungen: d.abrechnungen.filter((a) => a.employeeId === m.id),
        zahltage: d.zahltage,
        steuernummer: d.steuernummer,
      },
      bisJahr,
    ).map((meldung) => ({ ...meldung, employeeId: m.id })),
  );
}

/** Gesellschafter-Geschäftsführer ohne SV-Pflicht: keine Meldungen, kein Beitragsnachweis */
export const ohneSozialversicherung = (d: ListenDaten): string[] => d.mitarbeiter.filter((m) => m.person.lohn.art === "ggf").map((m) => nameVon(m.person));

/** Die Felder flach, wie sie ein Vermerk festhält */
export const werteVon = (e: Pick<Beitragsnachweis, "abschnitte">): SvPortalWert[] =>
  e.abschnitte.flatMap((a) => a.felder.map((f) => ({ abschnitt: a.titel, name: f.name, wert: f.wert })));

/**
 * Erster Monat, für den Haben Fristen nennt: der erste Lohnlauf in Haben, ohne Lohnlauf der laufende Monat. Was davor
 * liegt, hat die bisherige Lohnabrechnung gemeldet.
 */
export function startMonat(d: ListenDaten, heute: string): string {
  const laufend = heute.slice(0, 7);
  return d.ersterLohnlauf && d.ersterLohnlauf < laufend ? d.ersterLohnlauf : laufend;
}
