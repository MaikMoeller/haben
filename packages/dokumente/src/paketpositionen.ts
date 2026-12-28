import { plainFormattedText, priceBundles } from "@haben/core";
import type { Texts } from "./i18n.ts";
import { lineNumbers } from "./positionen.ts";
import type { InvoiceDocumentLine } from "./types.ts";

/** Position der E-Rechnung mit ihrer Nummer (BT-126); eine Pauschale bringt ihre Beschreibung (BT-154) schon als reinen Text mit */
export type EInvoiceLine = InvoiceDocumentLine & { lineId: string; plainDetail?: string };

/**
 * Positionen für die E-Rechnung (#2084). EN 16931 verlangt je Position Einzelpreis und Betrag (BT-146, BT-131), eine
 * Position mit ausgeblendetem Preis steht dort deshalb nicht einzeln. Die Positionen ohne Preis eines Pakets (gleicher
 * Steuersatz und gleiche Richtung, zwischen Überschriften und Zwischensummen: priceBundles in packages/core) stehen als
 * eine Pauschale zum Betrag ihrer Summe an der Stelle der ersten, benannt nach der Überschrift ihres Abschnitts, mit
 * Menge, Bezeichnung, Artikelnummer und Text jeder Position als Beschreibung (BT-154). Positionen mit Preis bleiben, wie sie sind; Summen und
 * Steuern je Satz ändern sich nicht. Einen Einzelpreis verlangt § 14 Abs. 4 Satz 1 UStG nicht, nur Menge und Art der
 * Leistung (Nr. 5) und das Entgelt je Steuersatz (Nr. 7); die Beschreibung steht im strukturierten Teil, wie es
 * Abschnitt 14.5 Abs. 15 Satz 2 UStAE (BMF-Schreiben vom 15.10.2025) für die E-Rechnung verlangt.
 */
export function eInvoiceLines(lines: readonly InvoiceDocumentLine[], t: Texts, grouped?: boolean): EInvoiceLine[] {
  // Nummern wie auf dem Blatt (#2259); eine Pauschale trägt die ihrer ersten Position
  const numbers = lineNumbers(lines, grouped);
  const bundles = bundlesOf(lines);
  const bundleAt = new Map(bundles.map((bundle) => [bundle.lines[0]!, bundle]));
  const bundled = new Set(bundles.flatMap((bundle) => bundle.lines));
  // Überschrift des Abschnitts je Position: die letzte bis zu ihr
  let heading = "";
  const sections = lines.map((line) => (heading = line.heading?.trim() || heading));
  return lines.flatMap((line, i) => {
    const bundle = bundleAt.get(i);
    if (!bundle) return bundled.has(i) ? [] : [{ ...line, lineId: numbers[i]! }];
    const members = bundle.lines.map((j) => lines[j]!);
    return [{ ...bundleLine(members, sections[i]!, bundle.sharesBlock, t), lineId: numbers[i]! }];
  });
}

/** Pauschalen der Positionen ohne Preis. Ein Abzug der Schlussrechnung und eine Kaution zählen nicht dazu; sie stehen immer mit Betrag im XML */
const bundlesOf = (lines: readonly InvoiceDocumentLine[]) => priceBundles(lines, (line) => Boolean(line.hidePrice) && !line.deductionOf && !line.kaution);

/**
 * Textzeilen zwischen den Positionen (#1210) als Hinweise der E-Rechnung (BT-22): Eine Position nach EN 16931 braucht Menge,
 * Einzelpreis und Betrag (BR-22, BR-26, BR-24), ein Text ohne sie ist keine. Davor steht die Nummer der Position (BT-126),
 * nach der er auf dem Blatt kommt; in einer Pauschale deren Nummer.
 */
export function textLineNotes(lines: readonly InvoiceDocumentLine[], t: Texts, grouped?: boolean): string[] {
  const numbers = lineNumbers(lines, grouped);
  const bundleStart = new Map(bundlesOf(lines).flatMap((bundle) => bundle.lines.map((i) => [i, bundle.lines[0]!] as const)));
  return lines.flatMap((line, i) => {
    const text = plainFormattedText(line.textAfter?.trim() ?? "");
    return text ? [t.afterLine(numbers[bundleStart.get(i) ?? i]!, text)] : [];
  });
}

/**
 * „2 Stk. Bezeichnung (Art.-Nr. …)“ und darunter der Text zur Position, wie das Blatt sie zeigt. Die Bezeichnung steht
 * wörtlich wie in BT-153, nur der Text verliert seine Formatierung, je Position für sich
 */
function memberText(line: InvoiceDocumentLine, t: Texts): string {
  const number = line.itemNumber?.trim();
  const text = line.detail?.trim();
  const title = `${t.quantity(line.quantity, line.unit)} ${line.description}${number ? ` (${t.columns.itemNumber} ${number})` : ""}`;
  return text ? `${title}\n${plainFormattedText(text)}` : title;
}

/** Pauschale aus den Positionen eines Pakets; hat der Block Pakete zu mehreren Sätzen, nennt ihr Name den Satz */
function bundleLine(members: InvoiceDocumentLine[], section: string, withRate: boolean, t: Texts): Omit<EInvoiceLine, "lineId"> {
  const first = members[0]!;
  const net = members.reduce((sum, line) => sum + line.net, 0);
  const name = section || t.bundle;
  return {
    position: first.position,
    description: withRate ? `${name} (${t.rate(first.taxRate)})` : name,
    plainDetail: members.map((line) => memberText(line, t)).join("\n"),
    // 1 Pauschale (LS): Einzelpreis = Betrag; bei Storno und Korrektur negativ wie jede Position
    quantity: 1000,
    unit: "Psch.",
    unitPrice: net,
    taxRate: first.taxRate,
    net,
  };
}
