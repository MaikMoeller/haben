import { euerErgebnis, type Cents, type EuerLineKey, type EuerResult } from "@haben/core";
import { depreciationForEuer, offeneAfa, withdrawalsForEuer } from "../buchhaltung/index.ts";
import type { Db, Tx } from "../../db/index.ts";
import { euerAusJournal, type EuerJournal } from "./euer-journal.ts";

/*
 * EÜR aus dem Journal (#542, #1116, docs/adr/journal-als-quelle.md, Entscheidung 3): die Zeilen aus euerAusJournal,
 * AfA, Privatnutzung und Entnahme von Anlagen und Privatnutzung gemieteter oder geleaster Fahrzeuge aus dem Journal,
 * sobald das Jahr gebucht ist, vorher aus Anlagenverzeichnis und Fahrzeugen. Ein Anlagenverkauf per Rechnung (#2022)
 * bleibt in Zeile 19 aus dem Journal. Die Monate für die Grafik netto wie computeEuer: Einnahmen und Ausgaben ohne Umsatz- und
 * Vorsteuer, Zahlungen an das Finanzamt, AfA, Privatnutzung und Entnahme; der Erlös eines Verkaufs ist eine Einnahme wie
 * vor #2022, als er noch in Zeile 15 stand.
 */

const EINNAHMEN_IM_MONAT = new Set<EuerLineKey>([
  "einnahmenKleinunternehmer",
  "einnahmenSteuerpflichtig",
  "einnahmenSteuerfrei",
  "kursgewinne",
  "sonstigeEinnahmen",
]);
const AUSGABEN_IM_MONAT = (key: EuerLineKey) =>
  key.startsWith("ausgabe:") ||
  key.startsWith("pauschale:") ||
  ["personal", "kursverluste", "steuerNebenleistungen", "schuldzinsen", "schuldzinsenAnlage", "sonstigeAusgaben"].includes(key);

export async function euerAusDemJournal(
  year: number,
  q: Db | Tx,
  { ohneManuelle = false, journal }: { ohneManuelle?: boolean; journal?: EuerJournal } = {},
): Promise<EuerResult> {
  const { summe, monate, ausAnlagen } = journal ?? (await euerAusJournal(year, q, ohneManuelle));
  // Noch nicht gebucht: AfA und Privatnutzung aus dem Anlagenverzeichnis und von gemieteten oder geleasten Fahrzeugen, an
  // Stelle dessen, was beide schon gebucht haben. Von Hand Gebuchtes und der Verkauf per Rechnung bleiben (#3085).
  const { anlagen, fahrzeuge } = await offeneAfa(year, q);
  const offen = anlagen + fahrzeuge > 0;
  const zeilen = { ...summe.zeilen };
  if (offen) for (const [key, betrag] of Object.entries(ausAnlagen.zeilen) as [EuerLineKey, Cents][]) zeilen[key] = (zeilen[key] ?? 0) - betrag;
  // Ohne Zeilen, die sich aufheben (Zahlung und Aufhebung): computeEuer verrechnet sie vorher, die Zeile entsteht dort nicht
  const summen = new Map((Object.entries(zeilen) as [EuerLineKey, Cents][]).filter(([, betrag]) => betrag !== 0));
  const monat = (m: (typeof monate)[number], einnahmen: boolean) =>
    (Object.entries(m.zeilen) as [EuerLineKey, Cents][])
      .filter(([key]) => (einnahmen ? EINNAHMEN_IM_MONAT.has(key) : AUSGABEN_IM_MONAT(key)))
      .reduce((s, [, betrag]) => s + betrag, einnahmen ? (m.anlagenverkauf ?? 0) - (m.importEuUst ?? 0) : 0);
  const ergebnis = euerErgebnis(
    year,
    summen,
    { einnahmen: monate.map((m) => monat(m, true)), ausgaben: monate.map((m) => monat(m, false)) },
    {
      bewirtungNichtAbziehbar: summe.bewirtungNichtAbziehbar,
      geschenkeNichtAbziehbar: summe.geschenkeNichtAbziehbar,
      gewerbesteuerNichtAbziehbar: summe.gewerbesteuerNichtAbziehbar,
    },
    offen ? await depreciationForEuer(year, q) : undefined,
    offen ? await withdrawalsForEuer(year, q) : undefined,
  );
  if (summe.importKuAbzuege) ergebnis.importKuAbzuege = summe.importKuAbzuege;
  const { importHinweise } = summe;
  if (importHinweise) {
    ergebnis.importHinweise = [...importHinweise.keys()];
    for (const zeile of [...ergebnis.einnahmen, ...ergebnis.ausgaben]) {
      const hinweise = ergebnis.importHinweise.filter((text) => importHinweise.get(text) === zeile.key);
      if (hinweise.length) zeile.note = hinweise.join(" ");
    }
  }
  return ergebnis;
}
