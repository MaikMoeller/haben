import { formatDecimal, parseEuro, taxIncluded, taxOf, type Allocation, type BasisPoints, type Cents, type DauerbelegBetrag } from "@haben/core";
import { flaecheAusAllocation, type FlaecheText } from "./flaeche.ts";

/** 19, 7 oder 0 %, am Eingangsbeleg auch ein eigener Satz (#696) */
export type BetragsSatz = BasisPoints;

/** Eine Zeile unter „Beträge je Steuersatz“ am Beleg; die Beträge als Text, wie eingetippt */
export interface Betragszeile extends Pick<DauerbelegBetrag, "kost1Id" | "kost2Id"> {
  key: number;
  taxRate: BetragsSatz;
  net: string;
  tax: string;
  /** Brutto laut Beleg (#917); folgt Netto und Vorsteuer, solange es nicht selbst eingegeben wurde */
  gross: string;
  /** Vorsteuer von Hand geändert: kein Vorschlag mehr aus dem Netto */
  taxTouched: boolean;
  /** Zuletzt eingegeben: Netto oder Brutto. Ein anderer Satz rechnet vom zuletzt eingegebenen Betrag aus neu */
  basis: "net" | "gross";
  /** Nur am Dauerbeleg: Kategorie der Position, wenn die Zeile eine eigene trägt (#1975) */
  category?: string | null;
  /** Nur am Dauerbeleg: Beschreibung der Position (#1975) */
  description?: string;
  /** Nur am Dauerbeleg: gespeicherter Schlüssel der Zeile (`key` in `amounts`), nicht der Schlüssel für React */
  zeilenKey?: string;
  /** Nur am Dauerbeleg: an einer Entnahme der Schlüssel der Zeile, zu der sie gehört (#1975) */
  parentKey?: string | null;
  /** Nur am Dauerbeleg: gespeicherte Beträge beim Laden, damit ein unverändertes Brutto seine Teilung behält (kleinbetraegeAus) */
  gespeichert?: { taxRate: BetragsSatz; gross: string; net: Cents; tax: Cents };
  /** Nur am Dauerbeleg an einer Entnahme: die Fläche, aus der ihr Betrag entsteht (#2812); beim Speichern `allocation` */
  flaeche?: FlaecheText;
}

/**
 * Bruttobetrag in Entgelt (Netto) und enthaltene Steuer aufteilen, wie es § 35 Abs. 1 UStDV für Kleinbetragsrechnungen
 * nach § 33 UStDV (bis 250 €, nur Endbetrag und Steuersatz) zum Vorsteuerabzug verlangt: 11,90 € zu 19 % → 10,00 + 1,90.
 * Kaufmännisch gerundet wie `taxIncluded`; die UStDV regelt die Rundung nicht, eine Abweichung zur Rechnung korrigiert man von Hand.
 */
export function bruttoZerlegen(gross: Cents, taxRate: BetragsSatz): { net: Cents; tax: Cents } {
  const tax = taxIncluded(gross, taxRate);
  return { net: gross - tax, tax };
}

/** Brutto leer oder als Betrag lesbar; ein unlesbares Brutto sperrt Speichern wie ein unlesbares Netto */
export function bruttoLesbar(row: Pick<Betragszeile, "gross">): boolean {
  return row.gross.trim() === "" || parseEuro(row.gross) !== null;
}

/** Brutto aus Netto und Vorsteuer als Text; leer, solange beides leer ist, unverändert, solange eins nicht lesbar ist */
function bruttoText(net: string, tax: string, bisher: string): string {
  if (!net.trim() && !tax.trim()) return "";
  const n = parseEuro(net || "0");
  const t = parseEuro(tax || "0");
  return n === null || t === null ? bisher : formatDecimal(n + t);
}

/** Zeile aus gespeicherten Beträgen in Cent */
export function betragszeileAus(key: number, taxRate: BetragsSatz, net: Cents, tax: Cents, leer: boolean, taxTouched: boolean): Betragszeile {
  return {
    key,
    taxRate,
    net: leer ? "" : formatDecimal(net),
    tax: leer ? "" : formatDecimal(tax),
    gross: leer ? "" : formatDecimal(net + tax),
    taxTouched,
    basis: "net",
  };
}

/**
 * Änderung an einer Zeile. Brutto eingegeben: Netto und Vorsteuer daraus. Netto oder Satz geändert: Vorsteuer vorschlagen,
 * solange sie nicht von Hand geändert wurde, bei selbst geschuldeter Steuer (§ 13b, ig. Erwerb) immer. Netto oder Vorsteuer
 * geändert: Brutto folgt. Bei selbst geschuldeter Steuer gibt es kein Brutto, gezahlt wird das Netto.
 */
export function aendereBetragszeile(row: Betragszeile, patch: Partial<Omit<Betragszeile, "key">>, selbstGeschuldet: boolean): Betragszeile {
  const next: Betragszeile = { ...row, ...patch };
  if ("gross" in patch && !selbstGeschuldet) {
    next.basis = "gross";
    return vonBrutto(next);
  }
  if ("net" in patch) next.basis = "net";
  if ("taxRate" in patch && next.basis === "gross" && !selbstGeschuldet) return vonBrutto(next);
  if ((selbstGeschuldet || !next.taxTouched) && ("net" in patch || "taxRate" in patch)) {
    const net = parseEuro(next.net || "0");
    if (net !== null) next.tax = formatDecimal(taxOf(net, next.taxRate));
  }
  if ("tax" in patch) next.basis = "net";
  next.gross = bruttoText(next.net, next.tax, next.gross);
  return next;
}

/** Netto und Vorsteuer aus dem Brutto; die Vorsteuer gilt dann wieder als vorgeschlagen */
function vonBrutto(row: Betragszeile): Betragszeile {
  if (!row.gross.trim()) return { ...row, net: "", tax: "", taxTouched: false };
  const gross = parseEuro(row.gross);
  if (gross === null) return row;
  const { net, tax } = bruttoZerlegen(gross, row.taxRate);
  return { ...row, net: formatDecimal(net), tax: formatDecimal(tax), taxTouched: false };
}

/**
 * Zeile aus gespeicherten Beträgen, beim erneuten Öffnen eines Belegs (#1099) oder Dauerbelegs (#1059). Gespeichert sind nur
 * Netto und Steuer; daraus folgt, wie die Zeile entstand. Von Hand geändert ist eine Steuer nur, wenn sie weder aus dem Netto
 * noch aus Netto plus Steuer als Brutto folgt; dann bleibt sie stehen, etwa ein Cent Abweichung laut Rechnung. Folgt sie nur
 * aus dem Brutto (45,00 € zu 19 %: 37,82 € + 7,18 €, aus dem Netto wären es 7,19 €), war das Brutto die Eingabe: Ein anderer
 * Satz behält es wie direkt nach der Eingabe (docs/belege.md, Beträge).
 */
export function betragszeileGespeichert(key: number, taxRate: BetragsSatz, net: Cents, tax: Cents, leer: boolean): Betragszeile {
  const ausNetto = tax === taxOf(net, taxRate);
  const ausBrutto = tax === taxIncluded(net + tax, taxRate);
  return { ...betragszeileAus(key, taxRate, net, tax, leer, !ausNetto && !ausBrutto), basis: ausBrutto && !ausNetto ? "gross" : "net" };
}

/**
 * Zeile eines gespeicherten Dauerbelegs (#1059). Ohne Steuerausweis ist die gespeicherte Steuer 0 keine Eingabe: Haben rechnet
 * sie für den Fall vor, dass der Haken gesetzt wird. Mit Steuerausweis wie am Beleg (`betragszeileGespeichert`).
 */
export function betragszeileAusVorlage(
  key: number,
  a: Pick<DauerbelegBetrag, "kost1Id" | "kost2Id"> & {
    taxRate: BetragsSatz;
    net: Cents;
    tax: Cents;
    category?: string | null;
    description?: string;
    key?: string;
    parentKey?: string | null;
    allocation?: Allocation | null;
  },
  steuerAusgewiesen: boolean,
  /** Eine Zeile ohne Betrag mit 0,00 zeigen statt leer, etwa die betriebliche Zeile neben einer Entnahme bei 100 % privat */
  nullZeigen = false,
): Betragszeile {
  const leer = !nullZeigen && a.net === 0 && a.tax === 0;
  const zeile = !steuerAusgewiesen
    ? betragszeileAus(key, a.taxRate, a.net, taxOf(a.net, a.taxRate), leer, false)
    : betragszeileGespeichert(key, a.taxRate, a.net, a.tax, leer);
  // Kategorie, Beschreibung, Schlüssel und Verweis gehören zur Position und müssen ein Speichern überstehen (#1975)
  const flaeche = flaecheAusAllocation(a.allocation);
  return {
    ...zeile,
    ...(a.category === undefined ? {} : { category: a.category }),
    ...(a.description === undefined ? {} : { description: a.description }),
    ...(a.kost1Id == null ? {} : { kost1Id: a.kost1Id }),
    ...(a.kost2Id == null ? {} : { kost2Id: a.kost2Id }),
    ...(a.key === undefined ? {} : { zeilenKey: a.key }),
    ...(a.parentKey === undefined || a.parentKey === null ? {} : { parentKey: a.parentKey }),
    ...(flaeche === null ? {} : { flaeche }),
    gespeichert: { taxRate: a.taxRate, gross: zeile.gross, net: a.net, tax: a.tax },
  };
}

/**
 * Netto und Steuer der Zeilen einer Kleinbetragsrechnung aus dem Endbetrag (§ 35 Abs. 1 UStDV, `bruttoZerlegen`), in der
 * Reihenfolge der Zeilen; null bei ungültigem Betrag. Sind alle Zeilen eines Satzes unverändert geladen und stimmt ihre
 * summierte gespeicherte Steuer mit `taxIncluded` des Satz-Endbetrags überein, bleibt ihre gespeicherte Teilung: Eine
 * umgestellte Entnahme und ihre Zeile teilen sich die Aufteilung des Satzes, je Zeile neu aufgeteilt wiche die Steuer um
 * einen Cent ab (#1975). Sonst (Zeile geändert/entfernt, Satz gewechselt oder aus Steuerausweis umgestellt) wird jede
 * Zeile des Satzes für sich aufgeteilt, wie der Server es ebenso annimmt.
 */
export function kleinbetraegeAus(rows: readonly Pick<Betragszeile, "taxRate" | "gross" | "gespeichert">[]): ({ net: Cents; tax: Cents } | null)[] {
  const unveraendert = (a: (typeof rows)[number]) => a.gespeichert?.taxRate === a.taxRate && a.gespeichert.gross === a.gross;
  const behalten = new Set(
    [...new Set(rows.map((a) => a.taxRate))].filter((rate) => {
      const satz = rows.filter((a) => a.taxRate === rate);
      if (!satz.every(unveraendert)) return false;
      const summe = satz.reduce((s, a) => ({ net: s.net + a.gespeichert!.net, tax: s.tax + a.gespeichert!.tax }), { net: 0, tax: 0 });
      return summe.tax === taxIncluded(summe.net + summe.tax, rate);
    }),
  );
  return rows.map((a) => {
    if (a.gespeichert && behalten.has(a.taxRate)) return { net: a.gespeichert.net, tax: a.gespeichert.tax };
    const gross = parseEuro(a.gross);
    return gross === null || gross < 0 ? null : bruttoZerlegen(gross, a.taxRate);
  });
}

/**
 * Haken „Das Dokument weist die Umsatzsteuer gesondert aus“ am Dauerbeleg (#1059). Aus: Das Brutto ist nicht mehr zu sehen,
 * Grundlage ist wieder das Netto (wie bei § 13b am Beleg); kein Satz ändert sich. An: Gibt es noch keine Zeile mit 19 %, springt
 * die Zeile mit 0 % auf 19 % und die Steuer wird aus dem Netto vorgeschlagen (#1100), denn 0 % ohne Haken ist kein gewählter Satz.
 * Sonst wird nichts neu gerechnet; die verborgene Steuer folgt dem Netto ohnehin, und ein zuvor eingegebenes Brutto bleibt auf
 * den Cent erhalten.
 */
export function steuerausweisUmschalten(rows: Betragszeile[], an: boolean): Betragszeile[] {
  if (!an) return rows.map((row) => ({ ...row, basis: "net" }));
  if (rows.some((row) => row.taxRate === 1900)) return rows;
  return rows.map((row) => {
    if (row.taxRate !== 0) return row;
    // Eine leere Zeile bleibt leer, statt 0,00 als Steuer und Brutto zu zeigen
    if (!row.net.trim()) return { ...row, taxRate: 1900, taxTouched: false };
    return aendereBetragszeile(row, { taxRate: 1900, taxTouched: false }, false);
  });
}
