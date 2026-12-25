import { toCsv, type Cents } from "./money.ts";

/*
 * CSV der Kostenstellenauswertung (#3669): Kopf mit Zeitraum und Filtern, darunter die Summen je Kombination aus KOST1 und
 * KOST2 und die einzelnen Buchungen. Kennung und Bezeichnung stehen in eigenen Spalten, damit eine Tabellenkalkulation nach
 * der Kennung filtern kann.
 */

export interface Kostenstelle {
  code: string;
  name: string;
}

/** `betrag` ist der Aufwand bzw. die Ausgabe */
export interface KostenstellenBetraege {
  kost1: string | null;
  kost2: string | null;
  betrag: Cents;
  ertrag: Cents;
}

export interface KostenstellenExport {
  firma: string;
  zeitraum: string;
  modus: "buchung" | "euer";
  /** Filter: undefined heißt alle, "" ohne Kostenstelle */
  kost1: string | undefined;
  kost2: string | undefined;
  auswahl: { kost1: readonly Kostenstelle[]; kost2: readonly Kostenstelle[] };
  gruppen: readonly KostenstellenBetraege[];
  buchungen: readonly (KostenstellenBetraege & { datum: string | null; text: string; konto: string | null })[];
}

export const OHNE_KOSTENSTELLE = "Ohne Kostenstelle";

export const kostenstelleName = (code: string | null, liste: readonly Kostenstelle[]): string =>
  code ? (liste.find((k) => k.code === code)?.name ?? code) : OHNE_KOSTENSTELLE;

/** „100 · Werkstatt“, „Ohne Kostenstelle“ oder ohne Stammsatz nur die Kennung */
export function kostenstelleText(code: string | null, liste: readonly Kostenstelle[]): string {
  const name = kostenstelleName(code, liste);
  return code && name !== code ? `${code} · ${name}` : name;
}

export function kostenstellenToCsv({ firma, zeitraum, modus, kost1, kost2, auswahl, gruppen, buchungen }: KostenstellenExport): string {
  const [einnahmen, ausgaben] = modus === "euer" ? ["Einnahmen", "Ausgaben"] : ["Ertrag", "Aufwand"];
  const filter = (code: string | undefined, liste: readonly Kostenstelle[]) => (code === undefined ? "Alle" : kostenstelleText(code || null, liste));
  const spalten = ["KOST1", "KOST1 Bezeichnung", "KOST2", "KOST2 Bezeichnung"];
  const stellen = (z: KostenstellenBetraege) => [
    z.kost1 ?? "",
    kostenstelleName(z.kost1, auswahl.kost1),
    z.kost2 ?? "",
    kostenstelleName(z.kost2, auswahl.kost2),
  ];
  const ertrag = gruppen.reduce((summe, g) => summe + g.ertrag, 0);
  const aufwand = gruppen.reduce((summe, g) => summe + g.betrag, 0);
  return toCsv([
    ["Kostenstellen", zeitraum],
    ["Firma", firma],
    ["Datum", modus === "euer" ? "EÜR-Datum" : "Buchungsdatum"],
    ["KOST1", filter(kost1, auswahl.kost1)],
    ["KOST2", filter(kost2, auswahl.kost2)],
    [],
    [...spalten, einnahmen!, ausgaben!, "Ergebnis"],
    ...gruppen.map((g) => [...stellen(g), g.ertrag, g.betrag, g.ertrag - g.betrag]),
    ["Gesamt", "", "", "", ertrag, aufwand, ertrag - aufwand],
    [],
    ["Datum", "Buchung", "Konto", ...spalten, einnahmen!, ausgaben!],
    ...buchungen.map((b) => [b.datum ?? "", b.text, b.konto ?? "", ...stellen(b), b.ertrag, b.betrag]),
  ]);
}
