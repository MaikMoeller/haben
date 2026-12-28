import { belegZahlungPosting, type Kontenrahmen } from "@haben/core";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { userMessage } from "../../errors.ts";
import { kassenbestandProblem } from "../bank/index.ts";
import { datevKostenstellenProblem, datumGesperrt, openBooks, vorschauZeilen, type VorschauZeile } from "../buchhaltung/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { ABRECHNUNG_NUR_EURO, abrechnungAmounts, betraegeDerEingabe, positionenDerAbrechnung, positionenDerEingabe } from "./beleg-eingabe.ts";
import { euroAmounts } from "./belegbetraege.ts";
import { belegbuchungPlanen, belegBuchungstagIn, leistungNochNichtAusgefuehrt, totalsOf, wirksameVorsteuer } from "./belegbuchung.ts";
import { belegZahlungstag, zahlungGetrennt } from "./belegzahlung.ts";
import { betriebeDerPositionen } from "./beleg-betriebe.ts";
import { pruefeBuchungsreife } from "./buchungsreife.ts";
import { documentInputSchema, type DocumentInput } from "./beleg-schema.ts";
import { resolveRate } from "./kurs.ts";
import type { Document, DocumentAmount } from "./documents.ts";
import { type Belegposition, belegKategorie } from "./positionen.ts";
import { VORLAGE_BUCHEN_TEXT, vorlagegrundlageInTx } from "./vorlagegrundlage.ts";
import { KEINE_ANLAGE, mitVorhandenenAnlagen } from "./vorhandene-anlagen.ts";

/*
 * „So wird gebucht“ (#1975): die Buchungen, mit denen Haben den Beleg buchen würde, aus dem Stand des Formulars, ohne zu
 * speichern. Dieselbe Prüfung und Rechnung wie beim Buchen (pruefeBuchungsreife, belegbuchungPlanen, die Prüfungen von
 * post() und dem Kassenbuch), mit den Konten des Buchungsjahrs; lässt sich so nicht buchen, kommt der Grund statt der
 * Zeilen. Die Transaktion liest nur: Sie sperrt nichts und schreibt nichts.
 */

export interface VorschauBuchung {
  /** Buchungstag, ISO */
  datum: string;
  /** „Beleg“ oder die getrennte Zahlung (#2147) */
  art: "beleg" | "zahlung";
  zeilen: VorschauZeile[];
}

export type Buchungsvorschau =
  | {
      kontenrahmen: Kontenrahmen;
      buchungen: VorschauBuchung[];
      /** Was nach dem Buchen noch folgt, etwa die Freigabe der Vorsteuer im Monat der Ausführung (#693) */
      hinweis: string | null;
    }
  | { problem: string };

/** Beträge und Positionen eines gespeicherten Belegs, mit denen das Buchen rechnet */
type Gespeichert = { amounts: DocumentAmount[]; positionen: Belegposition[] };

const kursAmBeleg = ({ exchangeRate, exchangeRateSource, exchangeRateDate }: Document) => ({ exchangeRate, exchangeRateSource, exchangeRateDate });

/** Mit `gespeichert` (REST-API) zum gespeicherten Beleg statt zum Formular, das Haben beim Speichern neu auf den Cent verteilt */
export async function buchungsvorschau(id: string, input: DocumentInput, gespeichert?: Gespeichert): Promise<Buchungsvorschau> {
  const parsed = documentInputSchema.safeParse(input);
  if (!parsed.success) return { problem: parsed.error.issues[0]?.message ?? "Die Angaben lassen sich so nicht buchen." };
  try {
    return await db.transaction(
      async (tx) => {
        const [previous] = await tx.select().from(schema.documents).where(eq(schema.documents.id, id));
        if (!previous) return { problem: "Beleg nicht gefunden." };
        // Vorlagegrundlage (#3298): keine Buchung, kein Betrag, keine Ausgabe
        if (await vorlagegrundlageInTx(tx, id)) return { problem: VORLAGE_BUCHEN_TEXT };
        const {
          amounts: _amounts,
          positions: _positions,
          asset: gewaehlt,
          furtherAssets: weitere,
          averageTaxRate: _satz,
          lautBelegVerworfen: _verworfen,
          statedGross: _gesamt,
          abrechnung: _abrechnungEingabe,
          ...fields
        } = parsed.data;
        // Zum gespeicherten Beleg gehört der Kurs, mit dem seine Beträge gerechnet sind; mit ihm bucht auch bookDocumentIn
        const rate = gespeichert ? kursAmBeleg(previous) : await resolveRate(tx, parsed.data, previous, (await loadCompany(tx)).tageskurs);
        // Abrechnung über einen Zeitraum (#3005): Die Positionen sind die Aufstellung der Kosten des Zeitraums, gebucht
        // wird die Differenz aus Aufwand und Zahlungen — dieselbe Rechnung wie beim Speichern (beleg-speichern.ts). Aus
        // den Positionen gerechnet zeigte die Vorschau die Kostensumme, mit den schon bezahlten Abschlägen doppelt.
        // Fehlt das Feld (ältere Masken), bleibt der gespeicherte Merker stehen.
        const abrechnung = parsed.data.abrechnung === undefined ? previous.abrechnung : parsed.data.abrechnung;
        if (abrechnung && parsed.data.currency !== "EUR") return { problem: ABRECHNUNG_NUR_EURO };
        const kosten = abrechnung ? positionenDerAbrechnung(parsed.data) : null;
        // Ohne Kostenpositionen trägt die Differenz aus den Betragszeilen: der Eingabe, sonst den gespeicherten des Belegs
        const gegebeneBetraege =
          abrechnung && (kosten?.length ?? 0) === 0 && parsed.data.amounts.length === 0
            ? await tx.select().from(schema.documentAmounts).where(eq(schema.documentAmounts.documentId, id))
            : parsed.data.amounts;
        const amounts = abrechnung
          ? abrechnungAmounts(kosten ?? [], abrechnung, gegebeneBetraege, Boolean(fields.reverseCharge))
          : (gespeichert?.amounts ?? euroAmounts({ ...parsed.data, amounts: betraegeDerEingabe(parsed.data), exchangeRate: rate.exchangeRate }));
        const positionen = gespeichert?.positionen ?? (kosten ?? positionenDerEingabe(parsed.data, amounts)).map((p, i) => ({ ...p, position: i + 1 }));
        const { asset, furtherAssets } = await mitVorhandenenAnlagen(
          tx,
          belegKategorie(positionen) === "anlage" ? { asset: gewaehlt, furtherAssets: weitere } : KEINE_ANLAGE,
        );
        const doc = {
          ...previous,
          ...fields,
          ...rate,
          abrechnung,
          asset,
          furtherAssets,
          ...totalsOf(amounts, fields.reverseCharge),
        };
        const firma = await openBooks(tx);
        const tag = await belegBuchungstagIn(tx, doc, firma);
        // Was das Buchen ablehnt, nennt die Vorschau als Grund; in derselben Reihenfolge wie bookDocumentIn
        const satzzeilen = amounts.map((a) => ({ ...a, id: "", documentId: id, vorsteuerAnteil: a.vorsteuerAnteil ?? null }));
        const betriebe = await betriebeDerPositionen(tx, positionen, firma);
        const { wirksameBetraege } = wirksameVorsteuer(firma, doc, satzzeilen, positionen, betriebe);
        await pruefeBuchungsreife(tx, doc, satzzeilen, positionen, firma, wirksameBetraege, tag, false, betriebe);
        const buchungstag = tag!;
        const { lines, wieBank } = await belegbuchungPlanen(tx, doc, amounts, positionen, firma, buchungstag, { sperren: false, betriebe });
        const problem = (await datumGesperrt(tx, firma, buchungstag)) ?? datevKostenstellenProblem(firma, { date: buchungstag, description: "", lines });
        if (problem) return { problem };
        const buchungen: VorschauBuchung[] = [{ datum: buchungstag, art: "beleg", zeilen: await vorschauZeilen(tx, firma, buchungstag, "document", lines) }];
        // Bar oder privat bezahlt und früher gebucht, oder privat mit „Bezahlt am“: die Zahlung als eigene Buchung zum
        // Tag der Zahlung (#2147, #3625)
        if (zahlungGetrennt(doc, buchungstag)) {
          const datum = belegZahlungstag(doc);
          const gesperrt = await datumGesperrt(tx, firma, datum);
          if (gesperrt) return { problem: gesperrt };
          const zahlung = belegZahlungPosting(doc.gross, doc.payment, firma.kontenrahmen, firma.rechtsform);
          buchungen.push({ datum, art: "zahlung", zeilen: await vorschauZeilen(tx, firma, datum, "belegzahlung", zahlung) });
        }
        if (doc.payment === "kasse") {
          const kasse = await kassenbestandProblem(tx, doc.documentDate!, -doc.gross);
          if (kasse) return { problem: kasse };
        }
        return {
          kontenrahmen: firma.kontenrahmen,
          buchungen,
          hinweis: leistungNochNichtAusgefuehrt(wieBank, positionen)
            ? "Die Vorsteuer wartet auf die Ausführung der Leistung. In deren Monat gibt Haben sie mit einer eigenen Buchung frei."
            : null,
        };
      },
      { accessMode: "read only" },
    );
  } catch (error) {
    // Nur ein Fachfehler wird zum Grund; ein Programmfehler soll nicht als Grund in der Vorschau verschwinden
    const problem = userMessage(error);
    if (problem === undefined) throw error;
    return { problem };
  }
}
