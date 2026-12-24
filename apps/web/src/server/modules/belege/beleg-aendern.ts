import { betraegeAusPositionen, formatTaxRate, mehrereTeilleistungsmonate, type Cents, type ExpenseCategory } from "@haben/core";
import { eq } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import { totalsOf } from "./belegbuchung.ts";
import type { DocumentInput } from "./beleg-schema.ts";
import { updateDocumentIn } from "./beleg-speichern.ts";
import { eingabeAusStand, positionenStand, saetzeStand, satzLautBeleg } from "./beleg-stand-eingabe.ts";
import { DocumentError } from "./document-error.ts";
import type { Document, DocumentAmount } from "./documents.ts";
import { loadPositionen, type Belegposition } from "./positionen.ts";
import { vorlagegrundlageInTx } from "./vorlagegrundlage.ts";
import { type FreigabeHinweis, type FreigabeAblehnung, abgelehnt, nurImFormular, sperrenMitVersion, alsAblehnung } from "./beleg-version.ts";

/* Belege ändern über die REST-API (#439): Speichern wie im Formular (updateDocumentIn) auf dem Stand der gelesenen Version */

/** Felder am Beleg, die ein PATCH ändern kann */
type KopfFeld =
  | "supplierName"
  | "supplierUstId"
  | "supplierContactId"
  | "invoiceNumber"
  | "documentDate"
  | "dueDate"
  | "serviceFrom"
  | "serviceTo"
  | "payment"
  | "paidAt"
  | "note"
  | "vorsteuerAnteil"
  | "erstattetBezahltes"
  | "teilleistungen13b"
  | "reverseCharge"
  | "currency"
  | "asset"
  | "furtherAssets"
  | "statedGross";

/** Änderung eines offenen Belegs; was fehlt, bleibt, wie es gespeichert ist */
export interface BelegAenderung {
  felder: Partial<Pick<DocumentInput, KopfFeld>>;
  /** Ersetzt alle Positionen; Netto in der Währung des Belegs, die Steuer verteilt Haben */
  positionen?: { category: ExpenseCategory | null; description: string; taxRate: number; net: Cents; assetNumber?: number | null }[];
  /** Je Satz die Steuer laut Rechnung (in der Währung des Belegs) und der abziehbare Anteil; ohne Steuer rechnet Haben sie aus neuen Positionen, sonst bleibt die gespeicherte */
  saetze?: { taxRate: number; tax?: Cents; vorsteuerAnteil?: number | null }[];
  /** Gelesene Sätze laut Beleg ohne Position, die nicht gelten (#1975) */
  verworfeneSaetze?: number[];
}

type Ergebnis = { ok: true } | FreigabeAblehnung;

const ZUORDNUNG = "Die Positionen haben Kostenstellen, eigene Konten oder Privatanteile mit Bezug";
const ERSETZEN_NUR_IN_HABEN = `${ZUORDNUNG}; ersetzen lassen sie sich nur in Haben. Ohne lines bleiben sie erhalten.`;
const WECHSEL_NUR_IN_HABEN = `${ZUORDNUNG}; zwischen mit und ohne selbst geschuldete Steuer wechselst du dann nur in Haben.`;
/** Der Empfänger schuldet die Steuer nach § 13b Abs. 5 UStG, beim innergemeinschaftlichen Erwerb nach § 13a Abs. 1 Nr. 2 UStG */
const ZAHLBETRAG_NUR_MIT_LINES =
  "Mit selbst geschuldeter Steuer (reverseCharge) ist das Netto der Zahlbetrag, ohne sie das Brutto. Schick beim Wechsel lines mit, damit klar ist, wie gebucht wird.";
const STEUER_RECHNET_HABEN = "Bei selbst geschuldeter Steuer (reverseCharge) rechnet Haben die Steuer aus Netto und Satz. Lass tax weg.";
const WAEHRUNG_NUR_IN_HABEN = `${ZUORDNUNG}; die Währung wechselst du dann nur in Haben.`;
const WAEHRUNG_NUR_MIT_LINES =
  "Beträge rechnet Haben nicht von einer Währung in die andere um. Schick beim Wechsel der Währung (currency) lines mit den Beträgen laut Beleg mit.";
/** GET nennt net und tax in Euro: Ohne die Währung daneben würden zurückgeschickte Euro still zu Beträgen in Belegwährung */
const waehrungNennen = (waehrung: string) =>
  `Der Beleg ist in ${waehrung}: net in lines und tax in amounts gelten in dieser Währung, nicht in Euro. Schick currency mit, damit das klar ist.`;
const KONTIERUNG_GEAENDERT = "Mit dieser Änderung ergäben sich andere Beträge je Satz. Schick lines mit, damit klar ist, wie gebucht wird.";

type Satzbetrag = Pick<typeof schema.documentAmounts.$inferSelect, "net" | "tax" | "originalNet" | "originalTax">;

/** Ein Entwurf ohne Beträge; bei Fremdwährung ohne Kurs stehen nur die in Belegwährung da, die Steuer laut Beleg nur je Satz */
const ohneBetrag = (positionen: readonly Belegposition[], saetze: readonly Satzbetrag[]) =>
  positionen.every((p) => p.net === 0 && p.tax === 0 && !p.originalNet) && saetze.every((a) => a.net === 0 && a.tax === 0 && !a.originalNet && !a.originalTax);

/** Eine Position, deren Zuordnung die API beim Ersetzen verlöre: Kostenstelle, eigenes Konto, Verweis oder Fläche */
const mitZuordnung = (p: Belegposition) => Boolean(p.kost1Id || p.kost2Id || p.ownAccountId || p.parentId != null || p.allocation);

/** Ob die Änderung sagt, in welcher Währung ihre Beträge stehen, und beim Wechsel der Währung neue mitbringt */
function waehrungProblem(
  aenderung: BelegAenderung,
  doc: Document,
  positionen: readonly Belegposition[],
  saetze: readonly Satzbetrag[],
): FreigabeHinweis | null {
  const { currency } = aenderung.felder;
  const mitBetraegen = Boolean(aenderung.positionen) || (aenderung.saetze ?? []).some((s) => s.tax !== undefined);
  if (currency === undefined) return doc.currency !== "EUR" && mitBetraegen ? { path: "currency", message: waehrungNennen(doc.currency) } : null;
  if (currency === doc.currency || aenderung.positionen || ohneBetrag(positionen, saetze)) return null;
  return positionen.some(mitZuordnung) ? { path: "currency", message: WAEHRUNG_NUR_IN_HABEN } : { path: "lines", message: WAEHRUNG_NUR_MIT_LINES };
}

/** Ob die Änderung die Positionen ersetzen dürfte oder müsste; ein anderer Zahlbetrag verlangt sie ausdrücklich, ein Entwurf ohne Beträge hat keinen */
function positionenProblem(
  aenderung: BelegAenderung,
  doc: Document,
  positionen: readonly Belegposition[],
  saetze: readonly Satzbetrag[],
): FreigabeHinweis | null {
  const zugeordnet = positionen.some(mitZuordnung);
  if (aenderung.positionen) return zugeordnet ? { path: "lines", message: ERSETZEN_NUR_IN_HABEN } : null;
  const { reverseCharge } = aenderung.felder;
  if (reverseCharge === undefined || Boolean(reverseCharge) === Boolean(doc.reverseCharge)) return null;
  if (ohneBetrag(positionen, saetze)) return null;
  return zugeordnet ? { path: "reverseCharge", message: WECHSEL_NUR_IN_HABEN } : { path: "lines", message: ZAHLBETRAG_NUR_MIT_LINES };
}

type Betraege = { amounts: DocumentInput["amounts"] } | { problem: FreigabeHinweis };

/** Wie der Beleg nach der Änderung rechnet: in Fremdwährung und mit selbst geschuldeter Steuer */
type Rechenweise = { fremd: boolean; steuerSelbst: boolean };

/**
 * Beträge je Satz der Eingabe: neu aus den Positionen oder die gespeicherten, je Satz mit Steuer und Anteil aus `saetze`. Bei
 * Fremdwährung stehen sie in `originalNet` und `originalTax`, Euro rechnet euroAmounts; mit selbst geschuldeter Steuer gilt
 * dort keine Steuer aus `saetze`, eine andere als die gerechnete lehnt pruefeBetraege ab
 */
function betraegeDerAenderung(aenderung: BelegAenderung, gespeichert: DocumentInput["amounts"], { fremd, steuerSelbst }: Rechenweise): Betraege {
  const saetze = aenderung.saetze ?? [];
  const angabe = (taxRate: number) => saetze.find((s) => s.taxRate === taxRate);
  const steuer = fremd && steuerSelbst ? [] : saetze.flatMap((s) => (s.tax === undefined ? [] : [{ taxRate: s.taxRate, tax: s.tax }]));
  const lautAngabe = (taxRate: number) => steuer.find((s) => s.taxRate === taxRate)?.tax;
  const inBelegwaehrung = (a: { taxRate: number; net: Cents; tax: Cents }) =>
    fremd ? { taxRate: a.taxRate, net: 0, tax: 0, originalNet: a.net, originalTax: a.tax } : { ...a, originalNet: null, originalTax: null };
  const basis: DocumentInput["amounts"] = aenderung.positionen
    ? betraegeAusPositionen(aenderung.positionen, steuer).map(inBelegwaehrung)
    : gespeichert.map((a) => {
        const tax = lautAngabe(a.taxRate);
        if (tax === undefined) return a;
        return fremd ? { ...a, originalTax: tax } : { ...a, tax };
      });
  const ohnePosition = saetze.findIndex((s) => !basis.some((a) => a.taxRate === s.taxRate));
  if (ohnePosition >= 0) {
    const message = `Zum Satz ${formatTaxRate(saetze[ohnePosition]!.taxRate)} gibt es keine Position.`;
    return { problem: { path: `amounts.${ohnePosition}.taxRate`, message } };
  }
  const anteil = (taxRate: number) => {
    const gesetzt = angabe(taxRate)?.vorsteuerAnteil;
    if (gesetzt !== undefined) return gesetzt;
    return gespeichert.find((a) => a.taxRate === taxRate)?.vorsteuerAnteil ?? null;
  };
  return { amounts: basis.map((a) => ({ ...a, vorsteuerAnteil: anteil(a.taxRate) })) };
}

/** Ob das Speichern die Beträge je Satz ergab, die der Aufruf nennt, aus neuen Positionen folgen oder bleiben; sonst rollt die API zurück */
function pruefeBetraege(aenderung: BelegAenderung, verlangt: DocumentInput["amounts"], danach: readonly DocumentAmount[], fremd: boolean): void {
  const steuerDanach = new Map(danach.map((a) => [a.taxRate, satzLautBeleg(a, fremd).tax]));
  const andereSteuer = aenderung.saetze?.some((s) => s.tax !== undefined && s.tax !== steuerDanach.get(s.taxRate));
  if (andereSteuer) throw new DocumentError(STEUER_RECHNET_HABEN, { felder: ["amounts"] });
  if (saetzeStand(danach, fremd) !== saetzeStand(verlangt, fremd)) throw new DocumentError(KONTIERUNG_GEAENDERT, { felder: ["positions"] });
}

/** „Bezahlt am“ wie im Formular (#3625): nur bei privat bezahlt und nur, wenn es vom Belegdatum abweicht; ausdrücklich gesetzt prüft es das Speichern */
function bezahltAmWieImFormular(eingabe: DocumentInput, felder: BelegAenderung["felder"]): string | null {
  const paidAt = eingabe.paidAt ?? null;
  if (paidAt === eingabe.documentDate) return null;
  return felder.paidAt || eingabe.payment === "privat" ? paidAt : null;
}

/**
 * Häkchen, die das Formular nur zeigt, wo sie gelten, und sonst als „nein“ schickt (documentInput in -beleg-pruefung.ts):
 * „Erstattet bereits Bezahltes“ nur an einer Gutschrift über die Bank (#786), „Teilleistungen je Monat“ nur bei § 13b für
 * eine EU-Leistung ohne Gutschrift mit Teilleistungen in mehr als einem Monat (#2182). Ausdrücklich gesetzte prüft das
 * Speichern selbst. Das Vorzeichen steht in der Belegwährung: Ohne Kurs sind die Beträge in Euro 0.
 */
function haekchenWieImFormular(eingabe: DocumentInput, felder: BelegAenderung["felder"]): Pick<DocumentInput, "erstattetBezahltes" | "teilleistungen13b"> {
  const fremd = eingabe.currency !== "EUR";
  const { gross } = totalsOf(
    eingabe.amounts.map((a) => satzLautBeleg(a, fremd)),
    eingabe.reverseCharge,
  );
  const gutschriftUeberBank = gross < 0 && eingabe.payment === "bank";
  const teilleistungen = !fremd && eingabe.reverseCharge === "eu" && gross >= 0 && mehrereTeilleistungsmonate(eingabe.serviceFrom, eingabe.serviceTo);
  return {
    erstattetBezahltes: felder.erstattetBezahltes ?? (Boolean(eingabe.erstattetBezahltes) && gutschriftUeberBank),
    teilleistungen13b: felder.teilleistungen13b ?? (Boolean(eingabe.teilleistungen13b) && teilleistungen),
  };
}

/**
 * Ändert einen offenen Beleg mit derselben Funktion wie Speichern in Haben. Ohne Positionen und Steuer je Satz darf sich
 * an der Kontierung nichts ändern: Der Wechsel zwischen mit und ohne selbst geschuldete Steuer verlangt die Positionen, auch
 * wenn die Steuer je Satz zufällig gleich bliebe, denn der Zahlbetrag wäre ein anderer. Rechnete das Speichern überholte
 * Beträge neu, rollt die API zurück. Bei Fremdwährung gilt das für die Beträge laut Beleg; die in Euro folgen dem Kurs, den
 * das Speichern ermittelt. In eine andere Währung geht ein eigener Kurs nicht mit.
 */
export async function belegMitVersionAendern(actor: string, id: string, version: string, aenderung: BelegAenderung): Promise<Ergebnis> {
  try {
    return await withActor(actor, async (tx): Promise<Ergebnis> => {
      const doc = await sperrenMitVersion(tx, id, version);
      if ("code" in doc) return doc;
      const vorlage = await vorlagegrundlageInTx(tx, id);
      const grund = nurImFormular(doc) ?? (vorlage ? "Eine Vorlagegrundlage wird nicht gebucht." : null);
      if (grund) return abgelehnt("unprocessable", `${grund} Ändere den Beleg dort.`);
      const amounts = await tx.select().from(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id));
      const positionen = await loadPositionen(id, tx);
      const problem = waehrungProblem(aenderung, doc, positionen, amounts) ?? positionenProblem(aenderung, doc, positionen, amounts);
      if (problem) return abgelehnt("unprocessable", problem.message, [problem]);
      const stand = eingabeAusStand(doc, amounts, positionen);
      const waehrung = aenderung.felder.currency ?? doc.currency;
      const fremd = waehrung !== "EUR";
      const { reverseCharge = doc.reverseCharge } = aenderung.felder;
      const betraege = betraegeDerAenderung(aenderung, stand.amounts, { fremd, steuerSelbst: reverseCharge !== null });
      if ("problem" in betraege) return abgelehnt("unprocessable", betraege.problem.message, [betraege.problem]);
      const positionenDanach = aenderung.positionen ?? stand.positions ?? [];
      const eingabe: DocumentInput = {
        ...stand,
        // Wie im Formular: Ein anderer Name löst die Verknüpfung zum Kontakt, außer der Kontakt kommt mit
        ...(aenderung.felder.supplierName !== undefined && aenderung.felder.supplierName !== stand.supplierName ? { supplierContactId: null } : {}),
        ...(waehrung === doc.currency ? {} : { exchangeRate: null, exchangeRateDate: null }),
        ...aenderung.felder,
        ...(aenderung.positionen ? { positions: aenderung.positionen } : {}),
        amounts: betraege.amounts,
        // Wie das Formular: Ein Satz mit Position ist nicht verworfen, seine Steuer laut Beleg bleibt in der Auslesung
        lautBelegVerworfen: (aenderung.verworfeneSaetze ?? []).filter((satz) => !positionenDanach.some((p) => p.taxRate === satz)),
      };
      const wieImFormular = { paidAt: bezahltAmWieImFormular(eingabe, aenderung.felder), ...haekchenWieImFormular(eingabe, aenderung.felder) };
      await updateDocumentIn(tx, id, { ...eingabe, ...wieImFormular }, { positionenBehalten: !aenderung.positionen });
      const danach = await tx.select().from(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id));
      pruefeBetraege(aenderung, betraege.amounts, danach, fremd);
      const unveraendert = !aenderung.positionen && !aenderung.saetze?.length;
      if (unveraendert && positionenStand(await loadPositionen(id, tx), fremd) !== positionenStand(positionen, fremd)) {
        throw new DocumentError(KONTIERUNG_GEAENDERT, { felder: ["positions"] });
      }
      return { ok: true };
    });
  } catch (error) {
    return alsAblehnung(error);
  }
}
