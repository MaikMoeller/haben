import type { AssetKind, AssetMethod } from "./afa.ts";
import type { AssetAddition } from "./afa-nachtrag.ts";
import { afaJahr, ersterMonat, jahresende, letzterMonat, monthIndex } from "./afa-stufenplan.ts";
import type { BwaEuerPosten } from "./bwa.ts";
import type { EuerLineKey } from "./euer.ts";
import { roundHalfAwayFromZero, type Cents } from "./money.ts";
import type { Kontenrahmen } from "./posting.ts";
import type { Zeitraum } from "./bwa-zeitraum.ts";

/*
 * AfA in der BWA monatlich anteilig aus dem Anlagenverzeichnis (#1635). Gebucht wird die AfA je Anlage einmal im Jahr, zum
 * 31. Dezember bzw. am Abgangstag (assets-buchen.ts); die BWA verteilt sie auf die Monate, vor dem Buchen den Plan, danach
 * die gebuchte Jahres-AfA. Über das Jahr bleibt die Summe gleich, das Ergebnis der BWA also der Gewinn der EÜR bzw. das
 * Ergebnis der GuV.
 *
 * - Linear und degressiv in Zwölfteln ab dem Monat der Anschaffung bzw. Übernahme bis zum Abgangsmonat bzw. dem Ende der
 *   Nutzungsdauer (§ 7 Abs. 1 Satz 4 EStG, R 7.4 Abs. 8 EStR).
 * - GWG (§ 6 Abs. 2 EStG) und Computer und Software (BMF 22.02.2022) ganz im Monat der Anschaffung, ebenso das erste Jahr
 *   der Elektro-AfA (§ 7 Abs. 2a EStG, ohne Zwölftelung); deren Folgejahre gleichmäßig auf die Monate, im Abgangsjahr bis
 *   zum Abgangsmonat. Nachträgliche Anschaffungskosten eines GWG oder Computers stehen im Monat ihrer Entstehung (#3938);
 *   bei den übrigen Methoden zählen sie ab Jahresbeginn (afa-nachtrag.ts) und verteilen sich mit der AfA.
 * - Sammelposten (§ 6 Abs. 2a EStG): das Fünftel des Anschaffungsjahres auf die Monate ab der Anschaffung, die Folgejahre
 *   auf alle zwölf. Nicht in Zwölfteln wie die lineare AfA: Sonst wiche die Jahressumme vom Fünftel in der EÜR ab. Ein
 *   Abgang ändert den Sammelposten nicht (Satz 3).
 * - Sonder-AfA nach § 7g Abs. 5 EStG nicht verteilt, sondern im Monat der Buchung. Mit IAB-Herabsetzung (§ 7g Abs. 2)
 *   verteilt die BWA den Plan ohne Herabsetzung; die Abweichung zur gebuchten bzw. steuerlichen AfA steht im Monat der Buchung.
 * - Vor dem Buchen kommen auch Restbuchwert und Entnahme (am Abgangstag) und die Privatnutzung von Fahrzeugen (je Monat
 *   wie Kz 81) aus dem Anlagenverzeichnis, bei gemieteten und geleasten Fahrzeugen aus deren Angaben (#3085); nach dem
 *   Buchen stehen sie mit ihrem Datum im Journal.
 *
 * Von Hand gebuchte AfA ohne Anlage bleibt am Tag ihrer Buchung.
 */

/** Was die BWA zu einer Anlage in einem Jahr braucht; der Server liest es aus Anlagenverzeichnis und Plan */
export interface BwaAnlagenJahr {
  id: string;
  name: string;
  kind: AssetKind;
  method: AssetMethod;
  acquisitionDate: string;
  openingDate: string | null;
  disposalDate: string | null;
  /** Nur bei linear und degressiv */
  usefulLifeMonths: number | null;
  /** Wirtschaftsjahr (#2880), benannt nach dem Kalenderjahr seines Endes */
  jahr: number;
  /** Monat, in dem das Wirtschaftsjahr der Firma beginnt; Vorgabe Januar */
  beginnMonat?: number;
  /** Die AfA des Jahres ist gebucht: Die regelmäßige AfA kommt dann aus dem Journal, alles andere bleibt dort */
  gebucht: boolean;
  /** Regelmäßige AfA laut Plan, im Einzelunternehmen steuerlich mit IAB-Herabsetzung */
  afa: Cents;
  /** Regelmäßige AfA laut Plan ohne IAB-Herabsetzung: Sie bestimmt die Monatsanteile */
  afaOhneHerabsetzung: Cents;
  sonderAfa: Cents;
  /** Restbuchwert beim Abgang */
  restbuchwert: Cents;
  /** Privatnutzung je Monat (1–12): Entnahme und Umsatzsteuer darauf */
  privatnutzung: readonly { monat: number; entnahme: Cents; ust: Cents }[];
  /** Entnahme der Anlage am Abgangstag */
  entnahme: { wert: Cents; ust: Cents } | null;
  /** Nachträgliche Anschaffungskosten des Jahres (#3938) */
  additions?: readonly AssetAddition[];
}

/**
 * Privatnutzung eines gemieteten oder geleasten Fahrzeugs (#3085) in einem Jahr: je Monat wie Kz 81, gebucht mit der AfA
 * zum Jahresende (leased-vehicles-buchen.ts). Vor dem Buchen kommt sie aus den Angaben zum Fahrzeug, danach aus dem Journal.
 */
export interface BwaFahrzeugJahr {
  id: string;
  name: string;
  jahr: number;
  gebucht: boolean;
  privatnutzung: BwaAnlagenJahr["privatnutzung"];
}

/** Zeilen der EÜR, die das Anlagenverzeichnis bucht (euer-quelle.ts) */
export type BwaAnlagenZeile = "afa" | "sonderAfa" | "gwg" | "sammelposten" | "restbuchwert" | "anlagenabgang" | "privateKfz" | "ustEntnahmen";

/** Zeilen der regelmäßigen AfA: Sie verteilt die BWA auf die Monate */
const REGELMAESSIG: readonly BwaAnlagenZeile[] = ["afa", "gwg", "sammelposten"];

/**
 * Wie ein Betrag der regelmäßigen AfA im Monat steht: als Monatsanteil, ganz im Monat der Anschaffung (GWG, Computer und
 * Software, Elektro-AfA im ersten Jahr) oder als Abweichung der Jahres-AfA zur Verteilung am Tag der Buchung
 */
export type AfaVerteilung = "anteilig" | "voll" | "abweichung";

/** Ein Betrag aus dem Anlagenverzeichnis mit Datum; `verteilung` nur bei der regelmäßigen AfA */
export interface BwaAnlagenPosten {
  datum: string;
  zeilen: Partial<Record<BwaAnlagenZeile, Cents>>;
  verteilung?: AfaVerteilung;
}

/** Zeile der EÜR, in der die regelmäßige AfA einer Methode steht */
export const afaZeile = (method: AssetMethod): BwaAnlagenZeile => (method === "gwg" ? "gwg" : method === "sammelposten" ? "sammelposten" : "afa");

const jahrVon = (datum: string | null, a: Pick<BwaAnlagenJahr, "beginnMonat">) => (datum ? afaJahr(datum, a) : null);

/** Tag der Buchung im Jahr: der Abgangstag, sonst der letzte Tag des Wirtschaftsjahres (assets-buchen.ts) */
export function afaBuchungstag(a: Pick<BwaAnlagenJahr, "jahr" | "disposalDate" | "beginnMonat">): string {
  return jahrVon(a.disposalDate, a) === a.jahr ? a.disposalDate! : jahresende(a.jahr, a);
}

/** Die regelmäßige AfA des Jahres fällt ganz in den Monat der Anschaffung: GWG, Computer und Software, Elektro-AfA im ersten Jahr */
export function vollImAnschaffungsmonat(a: Pick<BwaAnlagenJahr, "method" | "acquisitionDate" | "jahr" | "beginnMonat">): boolean {
  return a.method === "gwg" || a.method === "digital" || (a.method === "elektro" && a.jahr === jahrVon(a.acquisitionDate, a));
}

/** Erster und letzter Monat (Index wie monthIndex) im Jahr, auf den die regelmäßige AfA fällt; leer (bis < von) vor dem Beginn */
export function afaMonate(
  a: Pick<BwaAnlagenJahr, "method" | "acquisitionDate" | "openingDate" | "disposalDate" | "usefulLifeMonths" | "jahr" | "beginnMonat">,
): [von: number, bis: number] {
  const start = monthIndex(a.openingDate ?? a.acquisitionDate);
  const von = Math.max(ersterMonat(a.jahr, a), start);
  const ende = letzterMonat(a.jahr, a);
  return von > ende ? [von, von - 1] : [von, letzterAfaMonat(a, start, von, ende)];
}

/**
 * Letzter Monat der regelmäßigen AfA im Jahr: der letzte des Wirtschaftsjahres (`ende`), der Abgangsmonat, das Ende der
 * Nutzungsdauer oder, ganz im Anschaffungsmonat, `von`
 */
function letzterAfaMonat(
  a: Pick<BwaAnlagenJahr, "method" | "acquisitionDate" | "disposalDate" | "usefulLifeMonths" | "jahr" | "beginnMonat">,
  start: number,
  von: number,
  ende: number,
): number {
  const abgang = a.disposalDate ? monthIndex(a.disposalDate) : Infinity;
  if (vollImAnschaffungsmonat(a)) return von;
  if (a.method === "sammelposten") return ende;
  if (a.method === "elektro") return Math.min(ende, abgang);
  return Math.min(ende, abgang, Math.max(start, monthIndex(a.acquisitionDate) + (a.usefulLifeMonths ?? 1) - 1));
}

/** Verteilt einen Betrag gleichmäßig auf n Teile, gerundet auf die Summe: Zusammen ergeben sie genau den Betrag */
export function gleichmaessig(betrag: Cents, n: number): Cents[] {
  const bis = (i: number) => roundHalfAwayFromZero((betrag * i) / n);
  return Array.from({ length: n }, (_, i) => bis(i + 1) - bis(i));
}

/** Datum eines Monats (Index wie monthIndex): sein letzter Tag, im Abgangsmonat der Abgangstag */
function monatsDatum(monat: number, disposalDate: string | null): string {
  if (disposalDate && monthIndex(disposalDate) === monat) return disposalDate;
  const jahr = Math.floor(monat / 12);
  return new Date(Date.UTC(jahr, (monat % 12) + 1, 0)).toISOString().slice(0, 10);
}

/**
 * Die Beträge einer Anlage im Jahr mit Datum. `gebuchteAfa` ist bei gebuchtem Jahr die regelmäßige AfA aus dem Journal;
 * sie wird verteilt wie der Plan, was davon abweicht (IAB-Herabsetzung), steht am Tag der Buchung. Ohne Buchung kommen
 * dazu Sonder-AfA, Restbuchwert, Entnahme und Privatnutzung aus dem Plan.
 */
export function anlagenPosten(a: BwaAnlagenJahr, gebuchteAfa: Cents = 0): BwaAnlagenPosten[] {
  const posten: BwaAnlagenPosten[] = [];
  const add = (datum: string, zeile: BwaAnlagenZeile, betrag: Cents, verteilung?: AfaVerteilung) => {
    if (betrag !== 0) posten.push({ datum, zeilen: { [zeile]: betrag }, ...(verteilung ? { verteilung } : {}) });
  };
  const zeile = afaZeile(a.method);
  const jahresAfa = a.gebucht ? gebuchteAfa : a.afa;
  const [von, bis] = afaMonate(a);
  const nachtraege = a.method === "gwg" || a.method === "digital" ? (a.additions ?? []) : [];
  const nachgetragen = nachtraege.reduce((s, n) => s + n.amount, 0);
  const anteile = gleichmaessig(a.afaOhneHerabsetzung - nachgetragen, bis - von + 1);
  const verteilung = vollImAnschaffungsmonat(a) ? "voll" : "anteilig";
  for (const [i, betrag] of anteile.entries()) add(monatsDatum(von + i, a.disposalDate), zeile, betrag, verteilung);
  for (const n of nachtraege) add(monatsDatum(monthIndex(n.date), a.disposalDate), zeile, n.amount, "voll");
  const buchungstag = afaBuchungstag(a);
  add(buchungstag, zeile, jahresAfa - nachgetragen - anteile.reduce((s, b) => s + b, 0), "abweichung");
  if (a.gebucht) return posten;
  add(buchungstag, "sonderAfa", a.sonderAfa);
  // Außerhalb des Abgangsjahres sind Restbuchwert und Entnahme 0 bzw. null
  if (a.disposalDate) {
    add(a.disposalDate, "restbuchwert", a.restbuchwert);
    add(a.disposalDate, "anlagenabgang", a.entnahme?.wert ?? 0);
    add(a.disposalDate, "ustEntnahmen", a.entnahme?.ust ?? 0);
  }
  posten.push(...privatnutzungPosten(a));
  return posten;
}

/** Privatnutzung je Monat am Monatsende, Entnahme und Umsatzsteuer je ein Posten wie im Journal */
function privatnutzungPosten({ jahr, privatnutzung }: Pick<BwaAnlagenJahr, "jahr" | "privatnutzung">): BwaAnlagenPosten[] {
  return privatnutzung.flatMap((p) => {
    const datum = monatsDatum(jahr * 12 + p.monat - 1, null);
    const je: [BwaAnlagenZeile, Cents][] = [
      ["privateKfz", p.entnahme],
      ["ustEntnahmen", p.ust],
    ];
    return je.filter(([, betrag]) => betrag !== 0).map(([zeile, betrag]) => ({ datum, zeilen: { [zeile]: betrag } }));
  });
}

/** Ein Posten der BWA aus dem Anlagenverzeichnis bzw. den Fahrzeugen, ohne Buchung */
function ausPlan(
  datum: string,
  zeilen: BwaAnlagenPosten["zeilen"],
  kontenrahmen: Kontenrahmen,
  sourceType: "asset" | "fahrzeug",
  anlage: NonNullable<BwaEuerPosten["quelle"]["anlage"]>,
): BwaEuerPosten {
  return {
    datum,
    kontenrahmen,
    zeilen: zeilen as Partial<Record<EuerLineKey, Cents>>,
    bewirtungNichtAbziehbar: 0,
    geschenkeNichtAbziehbar: 0,
    gewerbesteuerNichtAbziehbar: 0,
    quelle: { buchungId: "", sourceType, sourceId: anlage.id, rechnungId: null, belegId: null, konto: null, buchungsdatum: datum, anlage },
  };
}

/**
 * Die Posten der BWA mit der AfA aus dem Anlagenverzeichnis: Die regelmäßige AfA einer gebuchten Anlage verlässt den
 * Buchungstag und steht anteilig in den Monaten; was das Anlagenverzeichnis sonst bucht, bleibt mit seinem Datum. Nicht
 * gebuchte Jahre kommen ganz aus dem Plan, bei gemieteten und geleasten Fahrzeugen die Privatnutzung (#3085). Jeder Posten
 * einer Anlage bzw. eines Fahrzeugs trägt sie in `quelle.anlage`.
 */
export function mitAnlagenverzeichnis(
  posten: readonly BwaEuerPosten[],
  anlagen: readonly BwaAnlagenJahr[],
  kontenrahmen: Kontenrahmen,
  fahrzeuge: readonly BwaFahrzeugJahr[] = [],
): BwaEuerPosten[] {
  const gebucht = new Map(anlagen.filter((a) => a.gebucht).map((a) => [`${a.id}|${a.jahr}`, 0]));
  const namen = new Map([...anlagen, ...fahrzeuge].map((a) => [a.id, a.name]));
  const beginn = new Map(anlagen.map((a) => [a.id, a]));
  const ergebnis: BwaEuerPosten[] = [];
  for (const p of posten) {
    if (p.quelle.sourceType === "fahrzeug") {
      ergebnis.push({
        ...p,
        quelle: { ...p.quelle, anlage: { id: p.quelle.sourceId, name: namen.get(p.quelle.sourceId) ?? "", ausPlan: false, fahrzeug: true } },
      });
      continue;
    }
    if (p.quelle.sourceType !== "asset") {
      ergebnis.push(p);
      continue;
    }
    const anlage = { id: p.quelle.sourceId, name: namen.get(p.quelle.sourceId) ?? "", ausPlan: false };
    const key = `${p.quelle.sourceId}|${afaJahr(p.datum, beginn.get(p.quelle.sourceId) ?? {})}`;
    const zeilen = { ...p.zeilen };
    if (gebucht.has(key))
      for (const z of REGELMAESSIG) {
        gebucht.set(key, gebucht.get(key)! + (zeilen[z] ?? 0));
        delete zeilen[z];
      }
    ergebnis.push({ ...p, zeilen, quelle: { ...p.quelle, anlage } });
  }
  for (const a of anlagen)
    for (const { datum, zeilen, verteilung } of anlagenPosten(a, gebucht.get(`${a.id}|${a.jahr}`)))
      ergebnis.push(ausPlan(datum, zeilen, kontenrahmen, "asset", { id: a.id, name: a.name, ausPlan: true, ...(verteilung ? { verteilung } : {}) }));
  for (const f of fahrzeuge.filter((f) => !f.gebucht))
    for (const { datum, zeilen } of privatnutzungPosten(f))
      ergebnis.push(ausPlan(datum, zeilen, kontenrahmen, "fahrzeug", { id: f.id, name: f.name, ausPlan: true, fahrzeug: true }));
  return ergebnis;
}

/** Ob eine der Anlagen im Zeitraum Monatsanteile der AfA hat: Dann weist die BWA darauf hin. AfA ganz im Monat der Anschaffung ist kein Anteil */
export function afaAnteiligIn(anlagen: readonly BwaAnlagenJahr[], zeitraum: Zeitraum): boolean {
  return anlagen.some((a) => {
    const [von, bis] = afaMonate(a);
    if (a.afaOhneHerabsetzung === 0 || vollImAnschaffungsmonat(a)) return false;
    return `${monatsDatum(von, null).slice(0, 8)}01` <= zeitraum.bis && monatsDatum(bis, null) >= zeitraum.von;
  });
}
