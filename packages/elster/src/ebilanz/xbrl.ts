import { gcdFacts } from "./gcd.ts";
import type { AnlagenspiegelZeile, Cents, EbilanzZuordnung } from "@haben/core";
import { splitStrasse } from "../nachricht.ts";
import { elsterXml } from "../xml.ts";
import { type EbilanzKontensaldo, kontennachweis, kontennachweisXml } from "./kontennachweis.ts";
import {
  EbilanzError,
  type EbilanzTaxonomie,
  ebilanzPositionen,
  ebilanzSaldoSeite,
  ebilanzSummen,
  ebilanzTaxonomieDatum,
  ebilanzZeitraum,
} from "./taxonomie.ts";

/*
 * E-Bilanz (§ 5b EStG) einer Kapitalgesellschaft als XBRL-Instanz in der HGB-Taxonomie 6.9 oder 6.10 (taxonomie.ts), im
 * ELSTER-Umschlag der Datenart „Bilanz“ (ERiC-Dokumentation, Schnittstellenbeschreibungen/Sonstige/Bilanz,
 * ebilanz_000002.xsd; Beispiele Taxonomie_6_9 und Taxonomie_6_10). Übermittelt wird eine Steuerbilanz (accountingStandard
 * AO) mit Bilanz und GuV nach dem Gesamtkostenverfahren als Einzelabschluss, mit dem Kontennachweis (kontennachweis.ts).
 *
 * Die Werte kommen je Taxonomie-Position (Blatt) herein; Summen rechnet der Baustein nach den Rechenregeln der Taxonomie
 * (summation-item mit Gewicht) selbst. Mussfelder und Summenmussfelder ohne Wert stehen leer (xsi:nil), wie die
 * Finanzverwaltung es für nicht belegte Mussfelder vorsieht.
 */

export interface EbilanzInput {
  rechtsform?: "gmbh" | "ug" | "einzelunternehmen" | "ek";
  einkunftsart?: "gewerbe" | "selbstaendig";
  /** Wirtschaftsjahr, benannt nach dem Kalenderjahr seines Endes */
  year: number;
  /** Monat, in dem das Wirtschaftsjahr beginnt; ohne Angabe das Kalenderjahr (#2880) */
  beginnMonat?: number;
  /** Taxonomie nach dem Wirtschaftsjahr, ebilanzTaxonomie() */
  taxonomie: EbilanzTaxonomie;
  berichtigt?: boolean;
  steuernummer13: string;
  firma: { name: string; strasse: string; plz: string; ort: string; telefon?: string; email?: string };
  /** Werte je Blattposition der Taxonomie (ohne Präfix), im Vorzeichen der Position: Soll-Position Soll positiv */
  werte: Readonly<Record<string, Cents>>;
  /** Salden der Sachkonten je Position für den Kontennachweis */
  konten: readonly EbilanzKontensaldo[];
  /** Betriebsvermögensvergleich: Eigenkapital am Ende des Vorjahres, Ausschüttungen und Einlagen im Jahr */
  bvv: { eigenkapitalVorjahr: Cents; ausschuettungen: Cents; einlagen: Cents };
  /** Anlagenspiegel je Bilanzposition des Anlagevermögens (Blatt), Beträge positiv */
  anlagen: readonly AnlagenspiegelZeile[];
  herstellerId: string;
  produktVersion: string;
  test: boolean;
  /** Erstellungsdatum der Instanz, JJJJ-MM-TT */
  erstellt: string;
}

/**
 * Werte je Position aus den zugeordneten Salden (Soll − Haben): Soll-Positionen mit dem Saldo, Haben-Positionen mit
 * seinem Gegenwert. Das Jahresergebnis der GuV steht als Jahresüberschuss/-fehlbetrag im Eigenkapital, weil Haben es
 * nicht auf ein Konto abschließt.
 */
export function ebilanzWerte(zuordnung: readonly EbilanzZuordnung[], version: EbilanzTaxonomie, einzelunternehmen = false): Record<string, Cents> {
  const werte: Record<string, Cents> = {};
  for (const { position, betrag } of ebilanzKontensalden(zuordnung, () => "", version)) werte[position] = (werte[position] ?? 0) + betrag;
  const guv = Object.fromEntries(Object.entries(werte).filter(([name]) => name.startsWith("is.")));
  const ergebnis = ebilanzSummen(guv, version).get("is.netIncome") ?? 0;
  const ergebnisPosition = einzelunternehmen ? "bs.eqLiab.equity.subscribed.privateAccountSP.netIncome" : "bs.eqLiab.equity.netIncome";
  if (ergebnis !== 0) werte[ergebnisPosition] = (werte[ergebnisPosition] ?? 0) + ergebnis;
  if (einzelunternehmen && (ebilanzSummen(werte, version).get("bs.eqLiab.equity.subscribed.privateAccountSP") ?? 0) < 0) {
    // Taxonomie 6.9/6.10: nicht durch Vermögenseinlagen gedeckter Verlustanteil des Einzelunternehmers auf der Aktivseite.
    for (const [position, betrag] of Object.entries(werte)) {
      if (!position.startsWith("bs.eqLiab.equity.subscribed.privateAccountSP.")) continue;
      werte[position.replace("bs.eqLiab.equity.subscribed.privateAccountSP", "bs.ass.deficitNotCoveredByCapital.privateAccountSP")] = -betrag;
      delete werte[position];
    }
  }
  return werte;
}

/** Salden der Konten im Vorzeichen ihrer Position (Soll − Haben bei Soll-Positionen, Haben − Soll bei Haben-Positionen) */
export function ebilanzKontensalden(
  zuordnung: readonly EbilanzZuordnung[],
  kontoName: (account: string) => string,
  version: EbilanzTaxonomie,
): EbilanzKontensaldo[] {
  return zuordnung.map(({ account, saldo, position }) => ({
    account,
    name: kontoName(account),
    position,
    betrag: ebilanzSaldoSeite(version, position) === "credit" ? -saldo : saldo,
  }));
}

const decimal = (cents: Cents) => `${cents < 0 ? "-" : ""}${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

/** Fakten von Bilanz und GuV: alle Positionen mit Wert, dazu Muss- und Summenmussfelder leer */
function gaapFacts(summen: Map<string, Cents>, version: EbilanzTaxonomie, einzelunternehmen = false): string[] {
  return Object.entries(ebilanzPositionen(version, einzelunternehmen))
    .filter(([name, [req]]) => summen.has(name) || req === "M" || req === "S")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, [, , , , period]]) => {
      const context = period === "instant" ? "I-AKTJAHR" : "D-AKTJAHR";
      const value = summen.get(name);
      return value === undefined
        ? `<de-gaap-ci:${name} contextRef="${context}" unitRef="EUR" xsi:nil="true"/>`
        : `<de-gaap-ci:${name} contextRef="${context}" unitRef="EUR" decimals="2">${decimal(value)}</de-gaap-ci:${name}>`;
    });
}

/**
 * Anlagenspiegel (brutto) je Position des Anlagevermögens mit Wert, als Dimension dim_changes.nt.ass.gross der Taxonomie
 * (Rechenregel notesTableStmOfChgInFAssGross: Buchwert = Bruttowert − kumulierte AfA). Die Zeilen werden zu allen
 * übergeordneten Positionen bis bs.ass.fixAss summiert; der Buchwert je Position muss dem Bilanzwert gleichen.
 */
function anlagenspiegel(
  input: Pick<EbilanzInput, "year" | "anlagen" | "taxonomie"> & Partial<Pick<EbilanzInput, "rechtsform" | "beginnMonat">>,
  summen: Map<string, Cents>,
  entity: string,
): string[] {
  const positionen = ebilanzPositionen(input.taxonomie, input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek");
  const groups = new Map<string, AnlagenspiegelZeile>();
  const add = (position: string, z: AnlagenspiegelZeile) => {
    const g: AnlagenspiegelZeile = groups.get(position) ?? { position, akAnfang: 0, zugaenge: 0, abgaenge: 0, afaAnfang: 0, afaJahr: 0, afaAbgaenge: 0 };
    for (const key of ["akAnfang", "zugaenge", "abgaenge", "afaAnfang", "afaJahr", "afaAbgaenge"] as const) g[key] += z[key];
    if (z.sonderAfa) g.sonderAfa = (g.sonderAfa ?? 0) + z.sonderAfa;
    groups.set(position, g);
  };
  groups.set("bs.ass.fixAss", { position: "bs.ass.fixAss", akAnfang: 0, zugaenge: 0, abgaenge: 0, afaAnfang: 0, afaJahr: 0, afaAbgaenge: 0 });
  for (const zeile of input.anlagen) {
    if (!zeile.position.startsWith("bs.ass.fixAss.") || !positionen[zeile.position])
      throw new EbilanzError(`${zeile.position} ist keine Position des Anlagevermögens`);
    for (let p: string | null = zeile.position; p?.startsWith("bs.ass.fixAss"); p = positionen[p]![1]) add(p, zeile);
  }
  const wj = ebilanzZeitraum(input);
  const lines: string[] = [];
  for (const g of [...groups.values()].sort((a, b) => a.position.localeCompare(b.position))) {
    const id = `D-AS-${g.position}`;
    const gross = g.akAnfang + g.zugaenge - g.abgaenge;
    const accDepr = g.afaAnfang + g.afaJahr - g.afaAbgaenge;
    const buchwert = gross - accDepr;
    const bilanzwert = summen.get(g.position) ?? 0;
    if (buchwert !== bilanzwert) {
      throw new EbilanzError(`Anlagenspiegel ${g.position}: Buchwert ${decimal(buchwert)}, in der Bilanz ${decimal(bilanzwert)}`);
    }
    lines.push(
      `<xbrli:context id="${id}">${entity}<xbrli:period><xbrli:startDate>${wj.von}</xbrli:startDate><xbrli:endDate>${wj.bis}</xbrli:endDate></xbrli:period><xbrli:scenario><xbrldi:explicitMember dimension="de-gaap-ci:dim_changes.nt.ass.gross">de-gaap-ci:${g.position}</xbrldi:explicitMember><xbrldi:explicitMember dimension="de-gaap-ci:dim_taxTrans">de-gaap-ci:dim_taxBal</xbrldi:explicitMember></xbrli:scenario></xbrli:context>`,
    );
    const facts: [string, Cents][] = [
      ["grossCost.beginning", g.akAnfang],
      ["gross.addition", g.zugaenge],
      ["gross.release", g.abgaenge],
      ["gross.diff", 0],
      ["gross.movements", 0],
      ["gross.currChanges", 0],
      ["gross", gross],
      ["accDepr.beginning", g.afaAnfang],
      ["accDepr.DeprPeriod", g.afaJahr],
      ["accDepr.DeprPeriod.regular", g.afaJahr - (g.sonderAfa ?? 0)],
      ["accDepr.DeprPeriod.extraordinary", 0],
      // Die amtliche Taxonomie bezeichnet diese Position als Sonderabschreibung.
      ["accDepr.DeprPeriod.impairment", g.sonderAfa ?? 0],
      ["accDepr.DeprPeriod.EStG7g_2", 0],
      ["accDepr.DeprPeriod.EStG6b_3", 0],
      ["accDepr.addition", 0],
      ["accDepr.release", g.afaAbgaenge],
      ["accDepr.diff", 0],
      ["accDepr.movements", 0],
      ["accDepr.currChanges", 0],
      ["accDepr", accDepr],
      ["revaluation", 0],
      ["all", buchwert],
      ["all_Prev_period", g.akAnfang - g.afaAnfang],
    ];
    for (const [name, value] of facts) lines.push(`<de-gaap-ci:${name} contextRef="${id}" unitRef="EUR" decimals="2">${decimal(value)}</de-gaap-ci:${name}>`);
  }
  return lines;
}

/**
 * Absender für das Übertragungsprotokoll: bei der Datenart Bilanz „Name; Straße; Hausnummer; Hausnummerzusatz;
 * Adresszusatz; PLZ; Ort; Land; Telefon; E-Mail“, höchstens 256 Zeichen (ERiC-Entwicklerhandbuch 43, Kap. 9.7).
 */
export function datenlieferant(firma: EbilanzInput["firma"]): string {
  const anschrift = splitStrasse(firma.strasse);
  const teile = [
    firma.name,
    anschrift?.strasse ?? firma.strasse,
    anschrift?.hausnummer ?? "",
    anschrift?.zusatz ?? "",
    "",
    firma.plz,
    firma.ort,
    "Deutschland",
    firma.telefon ?? "",
    firma.email ?? "",
  ];
  return teile
    .map((t) => t.replaceAll(";", ",").trim())
    .join("; ")
    .slice(0, 256);
}

/**
 * Prüft, was ERiC sonst erst beim Senden fände, ohne XML zu bauen: Betriebsvermögensvergleich gegen GuV, Aktiva gegen
 * Passiva, Anlagenspiegel gegen Bilanz. Gibt die Summen samt Betriebsvermögensvergleich zurück.
 */
export function ebilanzPruefen(
  input: Pick<EbilanzInput, "year" | "taxonomie" | "werte" | "bvv" | "anlagen"> & Partial<Pick<EbilanzInput, "rechtsform" | "beginnMonat">>,
): Map<string, Cents> {
  const bilanz = ebilanzSummen(input.werte, input.taxonomie);
  const positionen = ebilanzPositionen(input.taxonomie, input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek");
  for (const [name, wert] of Object.entries(input.werte)) {
    if (wert !== 0 && !positionen[name]) throw new EbilanzError(`Position ${name} ist für diese Rechtsform nicht zulässig`);
  }
  // Betriebsvermögensvergleich: Eigenkapital zu Beginn und Ende, Ausschüttungen, Einlagen; er muss das Jahresergebnis ergeben
  const summen = ebilanzSummen(
    {
      ...input.werte,
      "BVV.profitLoss.assetsCurrentYear": (bilanz.get("bs.eqLiab.equity") ?? 0) - (bilanz.get("bs.ass.deficitNotCoveredByCapital") ?? 0),
      "BVV.profitLoss.assetsPreviousYear.assets": input.bvv.eigenkapitalVorjahr,
      "BVV.profitLoss.withdrawalDistrib": input.bvv.ausschuettungen,
      "BVV.profitLoss.contribution": input.bvv.einlagen,
    },
    input.taxonomie,
  );
  const bvv = summen.get("BVV.profitLoss") ?? 0;
  const ergebnis = summen.get("is.netIncome") ?? 0;
  if (input.werte["fpl.netIncome"] !== undefined && input.werte["fpl.netIncome"] !== ergebnis) {
    throw new EbilanzError("Der Ausgangsgewinn der steuerlichen Gewinnermittlung stimmt nicht mit der GuV überein");
  }
  if (bvv !== ergebnis) {
    throw new EbilanzError(
      `Der Betriebsvermögensvergleich ergibt ${decimal(bvv)}, die GuV ${decimal(ergebnis)}; Eigenkapital, Ausschüttungen und Einlagen prüfen`,
    );
  }
  const aktiva = summen.get("bs.ass") ?? 0;
  const passiva = summen.get("bs.eqLiab") ?? 0;
  if (aktiva !== passiva) throw new EbilanzError(`Aktiva (${decimal(aktiva)}) und Passiva (${decimal(passiva)}) sind nicht gleich`);
  anlagenspiegel(input, summen, "");
  return summen;
}

/**
 * Ab 6.10 muss der Buchwert des Anlagevermögens im Anlagenspiegel dem Wert in der Bilanz gleichen, auch wenn dort keiner
 * steht (Technischer Leitfaden 6.10, Tz. B.14.12.1 g; ERiC-Releasenotes 45.1, ERU-24975), und leer lässt ERiC ihn im
 * Anlagenspiegel nicht. Ohne Anlagen im Jahr bleibt der Anlagenspiegel deshalb weg (in 6.9 steht er wie bisher mit 0);
 * sind alle Anlagen abgeschrieben oder abgegangen, stehen ihre Positionen in der Bilanz mit 0, belegt im Kontennachweis
 * mit dem Eintrag ohne Konto, weil kein Konto einen Saldo hat.
 */
function anlagenOhneBuchwert(
  input: Pick<EbilanzInput, "taxonomie" | "anlagen"> & Partial<Pick<EbilanzInput, "rechtsform">>,
  summen: Map<string, Cents>,
): Map<string, Cents> {
  if (input.taxonomie === "6.9" || summen.has("bs.ass.fixAss")) return summen;
  const result = new Map(summen);
  const positionen = ebilanzPositionen(input.taxonomie, input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek");
  for (const { position } of input.anlagen) {
    for (let p: string | null = position; p && !result.has(p); p = positionen[p]?.[1] ?? null) result.set(p, 0);
  }
  return result;
}

/**
 * Ohne Buchung in der GuV, etwa im Jahr der Gründung, hätte die angekündigte GuV keinen Wert, und ERiC lehnt sie ab: „Zum
 * angekündigten Berichtsbestandteil '…GuV' liegen keine werthaltigen Angaben vor“. Der Jahresüberschuss steht dann mit 0
 * da, das nimmt ERiC 45.2.6.0 für 6.9 und 6.10 an (#2523); ab 6.10 belegt ihn der Kontennachweis mit dem Eintrag ohne Konto.
 */
function guvOhneBuchung(summen: Map<string, Cents>): Map<string, Cents> {
  return summen.has("is.netIncome") ? summen : new Map(summen).set("is.netIncome", 0);
}

/** Kontennachweis folgt demselben aktivischen Verlustausweis wie die Werte; vorhandene Konten bleiben nachgewiesen. */
function kapitalKontennachweise(input: EbilanzInput, summen: ReadonlyMap<string, Cents>): readonly EbilanzKontensaldo[] {
  const passiv = "bs.eqLiab.equity.subscribed.privateAccountSP";
  const aktiv = "bs.ass.deficitNotCoveredByCapital.privateAccountSP";
  if ((input.rechtsform !== "einzelunternehmen" && input.rechtsform !== "ek") || (summen.get(aktiv) ?? 0) <= 0) return input.konten;
  return input.konten.map((k) => (k.position.startsWith(`${passiv}.`) ? { ...k, position: k.position.replace(passiv, aktiv), betrag: -k.betrag } : k));
}

/** E-Bilanz im ELSTER-Umschlag, Datenart Bilanz; Empfänger ist das Finanzamt nach der Bundesfinanzamtsnummer */
export function buildEbilanzXml(input: EbilanzInput): string {
  if (!/^\d{13}$/.test(input.steuernummer13)) throw new EbilanzError("Steuernummer im ELSTER-Format (13 Ziffern) fehlt");
  const mitAnlagenspiegel = input.taxonomie === "6.9" || input.anlagen.length > 0;
  const summen = guvOhneBuchung(anlagenOhneBuchwert(input, ebilanzPruefen(input)));
  if (input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek") {
    // Ein angekündigter SGE-Berichtsteil braucht auch im Jahr ohne Gewinn einen Wert.
    if (!summen.has("fpl.netIncome")) {
      const ergebnis = summen.get("is.netIncome") ?? 0;
      summen.set("fpl.netIncome", ergebnis);
      summen.set("fpl", (summen.get("fpl") ?? 0) + ergebnis);
    }
    if (!summen.has("fpl")) summen.set("fpl", 0);
  }
  const nachweis = kontennachweis(summen, kapitalKontennachweise(input, summen), input.taxonomie);
  // 6.9 verlangt, wenn KS angekündigt ist, zu Bilanz und GuV je mindestens einen Kontensaldo (Technischer Leitfaden 6.9,
  // Tz. B.12); fehlt einer, bleibt es dort bei der Begründung. 6.10 verlangt den Nachweis je Position (kontennachweis.ts).
  const mitKontensalden = input.taxonomie === "6.9" ? ["bs.", "is."].every((teil) => nachweis.some((e) => e.position.startsWith(teil))) : nachweis.length > 0;
  const datum = ebilanzTaxonomieDatum(input.taxonomie);
  const gcd = `http://www.xbrl.de/taxonomies/de-gcd-${datum}`;
  const gaap = `http://www.xbrl.de/taxonomies/de-gaap-ci-${datum}`;
  const entity = `<xbrli:entity><xbrli:identifier scheme="http://www.rzf-nrw.de/Steuernummer">${input.steuernummer13}</xbrli:identifier></xbrli:entity>`;
  const wj = ebilanzZeitraum(input);
  const instanz = [
    `<ebilanz:EBilanz version="000002" xmlns:ebilanz="http://rzf.fin-nrw.de/RMS/EBilanz/2016/XMLSchema">`,
    `<ebilanz:stichtag>${wj.bis.replaceAll("-", "")}</ebilanz:stichtag>`,
    `<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:link="http://www.xbrl.org/2003/linkbase" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:iso4217="http://www.xbrl.org/2003/iso4217" xmlns:de-gcd="${gcd}" xmlns:de-gaap-ci="${gaap}">`,
    `<link:schemaRef xlink:type="simple" xlink:href="${gcd}/de-gcd-${datum}-shell.xsd"/>`,
    `<link:schemaRef xlink:type="simple" xlink:href="${gaap}/de-gaap-ci-${datum}-shell-fiscal.xsd"/>`,
    `<xbrli:context id="I-AKTJAHR">${entity}<xbrli:period><xbrli:instant>${wj.bis}</xbrli:instant></xbrli:period></xbrli:context>`,
    `<xbrli:context id="D-AKTJAHR">${entity}<xbrli:period><xbrli:startDate>${wj.von}</xbrli:startDate><xbrli:endDate>${wj.bis}</xbrli:endDate></xbrli:period></xbrli:context>`,
    `<xbrli:unit id="EUR"><xbrli:measure>iso4217:EUR</xbrli:measure></xbrli:unit>`,
    `<xbrli:unit id="PURE"><xbrli:measure>xbrli:pure</xbrli:measure></xbrli:unit>`,
    ...(mitAnlagenspiegel ? anlagenspiegel(input, summen, entity) : []),
    ...gcdFacts(input, mitKontensalden, mitAnlagenspiegel),
    ...gaapFacts(summen, input.taxonomie, input.rechtsform === "einzelunternehmen" || input.rechtsform === "ek"),
    ...(mitKontensalden ? kontennachweisXml(nachweis, input.taxonomie) : []),
    `</xbrli:xbrl>`,
    `</ebilanz:EBilanz>`,
  ];
  return elsterXml(
    {
      verfahren: "ElsterBilanz",
      datenArt: "Bilanz",
      testmerker: input.test ? "700000004" : undefined,
      herstellerId: input.herstellerId,
      datenlieferant: datenlieferant(input.firma),
    },
    // Kein Buchungsjahr: die ersten vier Ziffern der Steuernummer (Finanzamtsnummer)
    [{ ticket: "1", empfaenger: { id: "F", wert: input.steuernummer13.slice(0, 4) }, produktVersion: input.produktVersion, nutzdaten: instanz }],
  );
}
