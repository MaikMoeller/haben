import { z } from "zod";
import { bruttoAnteileGruppe, type NettoSteuer } from "./beleg-anteile.ts";
import { inMillis } from "./einheit-schema.ts";
import { EXPENSE_CATEGORIES, PRIVATENTNAHME } from "./kontenplan.ts";
import { prozentText, taxOf, type BasisPoints, type Cents, type Prozent } from "./money.ts";

/*
 * Privatanteil nach Fläche (#2721, docs/adr/positionen-allocation.md): Aus betrieblicher und ganzer Fläche entsteht der
 * Satz der Entnahme. Haben rundet den betrieblichen Anteil auf zwei Nachkommastellen auf, privat ist der Rest. Das ist eine
 * Festlegung von Haben: Für die private Nutzung verlangt UStAE 15.2c eine sachgerechte Schätzung ohne Rundungsregel. Die
 * Cent rechnet Haben danach wie jeden Prozentsatz (bruttoAnteile, B2). Gespeichert wird die Fläche an der Entnahme
 * (`document_splits.allocation`), in Tausendstel wie jede Menge.
 */

/*
 * Kategorien für Räume, an deren Positionen es den Privatanteil nach Fläche gibt, mit ihrer Bezeichnung in der Meldung:
 * Miete für Geschäftsräume und das häusliche Arbeitszimmer (#2853, Fläche statt eingetragenem Betrag). Die Bezeichnung steht
 * hier und nicht in kontenplan.ts, weil „Häusliches Arbeitszimmer (abziehbarer Anteil)“ einen Artikel braucht und der Satz
 * sonst die Kontobezeichnung mit Klammer trüge.
 */
const FLAECHE_KATEGORIEN: ReadonlyMap<string, string> = new Map([
  ["miete", "bei Miete für Geschäftsräume"],
  ["arbeitszimmer", "beim häuslichen Arbeitszimmer"],
]);

export const flaecheMoeglich = (category: string | null | undefined) => category != null && FLAECHE_KATEGORIEN.has(category);

/** Wie die Kategorie in der Meldung heißt: die Kontobezeichnung aus kontenplan.ts, sonst der Schlüssel */
const kategorieName = (category: string | null) =>
  category ? ((EXPENSE_CATEGORIES as Partial<Record<string, { label: string }>>)[category]?.label ?? category) : "diese Kategorie";

/** Warum es bei dieser Kategorie keinen Privatanteil nach Fläche gibt; der Satz nennt die Kategorie, um die es geht (#2853) */
export const flaecheZeileText = (category: string | null): string =>
  `Für ${kategorieName(category)} gibt es keinen Privatanteil nach Fläche; möglich ist er nur ${[...FLAECHE_KATEGORIEN.values()].join(" und ")}`;

/** Höchste Fläche: 100.000 qm */
export const FLAECHE_MAX = 100_000_000;

const millis = inMillis(z.number().int().min(1).max(FLAECHE_MAX));

/**
 * Wie ein Betrag einer Position entstand, gespeichert an der Entnahme. Heute nur die Fläche; eine spätere Art (etwa
 * Kilometer) bekommt ein eigenes `kind` in derselben Spalte.
 */
export const allocationSchema = z
  .discriminatedUnion("kind", [z.object({ kind: z.literal("area"), business: millis, total: millis })])
  .refine((a) => a.business < a.total && flaechenSatz(a).privat > 0, {
    message: "Die betriebliche Fläche ist kleiner als die ganze und lässt einen privaten Anteil",
  });

export type Allocation = z.output<typeof allocationSchema>;
export type Flaeche = Extract<Allocation, { kind: "area" }>;

/** Betrieblicher Anteil in Hundertsteln Prozent, aufgerundet, und der private Rest in Prozent */
export function flaechenSatz(f: { business: number; total: number }): { betrieblich: number; privat: Prozent } {
  const betrieblich = Math.ceil((f.business * 10_000) / f.total);
  const privat: Prozent = (10_000 - betrieblich) / 100;
  return { betrieblich, privat };
}

/**
 * Zeilen an ihrer Fläche aufgeteilt (#2812): die Entnahme aus dem Satz der Fläche (B2, wie jede Unterzeile am Beleg) und
 * der betriebliche Rest. Übergeben werden die Positionen **eines Steuersatzes**: Sie runden je privatem Anteil gemeinsam,
 * der Anteil wird einmal aus ihrer Summe gerundet und nach dem größten Rest verteilt (#3035, bruttoAnteileGruppe) —
 * sonst hinge die EÜR-Zeile davon ab, in wie viele Zeilen der Beleg geschnitten ist, und ein anderer Anteil verschöbe den
 * Cent auf ein anderes Aufwandskonto. Der Dauerbeleg speichert beide Hälften als eigene
 * Position, damit der erzeugte Beleg sie ohne Nachrechnen trägt; zusammen ergeben sie centgenau die eingegebene Zeile.
 */
export function flaechenTeile(zeilen: readonly { betrag: NettoSteuer; allocation: Allocation }[]): { business: NettoSteuer; private: NettoSteuer }[] {
  return bruttoAnteileGruppe(zeilen.map((z) => ({ betrag: z.betrag, anteil: { prozent: flaechenSatz(z.allocation).privat } })));
}

/**
 * Die Rechnung als Text, etwa „= 18,3661 % betrieblich, aufgerundet auf 18,37 %, privat 81,63 %“. Der genaue Anteil steht
 * mit so vielen Stellen, dass er sich vom aufgerundeten unterscheidet; ohne Rundung fehlt „aufgerundet“.
 */
export function flaechenRechnung(f: { business: number; total: number }): string {
  const { betrieblich, privat } = flaechenSatz(f);
  const satz: Prozent = betrieblich / 100;
  const gerundet = `${prozentText(satz)} %`;
  if ((f.business * 10_000) % f.total === 0) return `= ${gerundet} betrieblich, privat ${prozentText(privat)} %`;
  const genau = (f.business * 100) / f.total;
  const stellen = [4, 5, 6, 7, 8].find((d) => Math.round(genau * 10 ** d) % 10 ** (d - 2) !== 0) ?? 8;
  const text = new Intl.NumberFormat("de-DE", { maximumFractionDigits: stellen }).format(genau);
  return `= ${text} % betrieblich, aufgerundet auf ${gerundet}, privat ${prozentText(privat)} %`;
}

type Zeile = {
  category: string | null;
  taxRate: BasisPoints;
  net: Cents;
  tax?: Cents | null;
  originalNet?: Cents | null;
  parentId?: number | null;
  allocation?: Allocation | null;
};

/**
 * Was gegen die Flächen der Positionen spricht: eine Fläche nur an einer Entnahme mit Verweis unter einer Kategorie für
 * Räume, und Netto und Steuer müssen zum Satz passen. B2 rundet Brutto und Steuer getrennt; in einer Gruppe verteilt der
 * größte Rest beide je für sich, sodass jede Position in jedem der beiden um weniger als einen Cent vom genauen Anteil
 * abweicht. Das Netto der Entnahme, Brutto minus Steuer, kann deshalb bis zu zwei Cent neben dem genauen
 * Zeilen-Nettoanteil liegen (#3046). Die Steuer der Entnahme steht gegen die aus dem Netto gerechnete Steuer der
 * Position, nicht gegen die verteilte: Eine Steuer laut Rechnung, die davon abweicht, trägt der Betrieb. In Fremdwährung
 * zählt das Netto laut Beleg (`originalNet`); ihre Steuer steht erst mit dem Kurs fest und verteilt der Server.
 * `parentId` ist der Platz (ab 1) der Ausgangsposition.
 */
export function flaecheIssues(positionen: readonly Zeile[]): string[] {
  const issues: string[] = [];
  positionen.forEach((p, i) => {
    if (!p.allocation) return;
    const name = `Position ${i + 1}`;
    const ausgang = p.parentId ? positionen[p.parentId - 1] : undefined;
    if (p.category !== PRIVATENTNAHME || !ausgang) {
      issues.push(`${name}: Eine Fläche gibt es nur an einem Privatanteil`);
      return;
    }
    if (!flaecheMoeglich(ausgang.category)) {
      issues.push(`${name}: ${flaecheZeileText(ausgang.category)}`);
      return;
    }
    const netto = (z: Zeile) => z.originalNet ?? z.net;
    const { privat } = flaechenSatz(p.allocation);
    const daneben = (teil: Cents, ganz: Cents, cent: number) => Math.abs(teil - (ganz * Math.round(privat * 100)) / 10_000) > cent;
    // Brutto eingegeben ist die Steuer der Position Brutto minus Netto, bis zu einem Cent neben der aus dem Netto: ein Cent mehr Spiel
    const steuer = p.originalNet == null && p.tax != null ? p.tax : null;
    const ganz = netto(ausgang) + netto(p);
    if (daneben(netto(p), ganz, 2) || (steuer !== null && daneben(steuer, taxOf(ganz, p.taxRate), 2)))
      issues.push(`${name}: Der Privatanteil passt nicht zur Fläche, laut Fläche sind ${prozentText(privat)} % privat`);
  });
  return issues;
}
