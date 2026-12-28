import { addDays, gespeicherterAnteil, naechsterWerktag, postenAus, roundHalfAwayFromZero, skontoTermin, type LiquiditaetsPosten } from "@haben/core";
import { inArray } from "drizzle-orm";
import { db, schema } from "../../db/index.ts";
import { openPositions, type OpenPosition } from "../auswertungen/index.ts";
import { transferCandidates } from "../bank/index.ts";
import type { Kontext } from "./kontext.ts";
import { erwartung, ladeZahlungsverhalten } from "./zahlungsverhalten.ts";

/*
 * Offene Posten wie unter Auswertungen › Offene Posten (`openPositions`): Forderungen aus festgeschriebenen Rechnungen
 * (erwartet zur Fälligkeit), Verbindlichkeiten aus gebuchten Belegen mit Zahlung „Bank“ (fest; mit dem Schalter `skonto`
 * zum Skonto-Termin, #2538) und Zahllast bzw. Erstattung abgegebener Voranmeldungen (Zahllast fest, Erstattung erwartet:
 * wann sie kommt, entscheidet das Finanzamt).
 */

const text = (p: OpenPosition) => [p.number, p.rate && `Rate ${p.rate.nr} von ${p.rate.von}`, p.party].filter(Boolean).join(" · ");

/** Median der Tage über Fälligkeit, wenn er für den Posten gilt: nicht bei einer Erstattung und nicht bei Raten, deren Termine vereinbart sind (#4065) */
export const zahltErfahrungsgemaess = (p: Pick<OpenPosition, "open" | "rate">, median: number | undefined): number | undefined =>
  p.open > 0 && !p.rate ? median : undefined;

/**
 * Umsatzsteuer im offenen Betrag einer Rechnung, anteilig wie bei einer Teilzahlung. Nur bei Istversteuerung entsteht sie
 * erst mit dem Zahlungseingang (§ 13 Abs. 1 Nr. 1 Buchst. b UStG); bei Sollversteuerung ist sie mit der Rechnung schon
 * gebucht und steckt in der Voranmeldung.
 */
export async function steuerJeRechnung(ids: string[]): Promise<Map<string, { tax: number; gross: number }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.invoices.id, tax: schema.invoices.tax, gross: schema.invoices.gross })
    .from(schema.invoices)
    .where(inArray(schema.invoices.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
}

/** Kontakt je Rechnung und ob sie per Lastschrift eingezogen wird */
async function kontaktJeRechnung(ids: string[]): Promise<Map<string, { id: string; lastschrift: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.invoices.id, contactId: schema.invoices.contactId, art: schema.invoices.paymentMethod })
    .from(schema.invoices)
    .where(inArray(schema.invoices.id, ids));
  return new Map(rows.flatMap((r) => (r.contactId ? [[r.id, { id: r.contactId, lastschrift: r.art === "lastschrift" }] as const] : [])));
}

/**
 * Forderungen: zu dem Tag, an dem der Kunde erfahrungsgemäß zahlt (Fälligkeit plus Median der Tage über Fälligkeit, #2759),
 * sonst zur Fälligkeit; Lastschriften und vereinbarte Raten (#4065) bleiben dort. Überfällige stehen frühestens am nächsten Werktag als geschätzt;
 * `ueberfaellige: false` lässt sie weg.
 */
async function forderungen(k: Kontext, receivables: OpenPosition[], ueberfaellige: boolean): Promise<LiquiditaetsPosten[]> {
  const steuern = await steuerJeRechnung(receivables.map((r) => r.id));
  const verhalten = await ladeZahlungsverhalten(
    k,
    receivables.map((r) => r.id),
  );
  const kontakte = await kontaktJeRechnung(receivables.map((r) => r.id));
  const naechsterTag = naechsterWerktag(addDays(k.heute, 1), k.bundesland);
  return receivables.flatMap((r) => {
    const ueberfaellig = r.dueDate < k.heute;
    // Weggelassen werden nur Eingänge: eine Erstattung an den Kunden (Storno einer bezahlten Rechnung) bleibt zu zahlen
    if (ueberfaellig && !ueberfaellige && r.open > 0) return [];
    // Eine Erstattung (open < 0) und Lastschriften behalten ihren Termin; sonst zählt, wann der Kunde erfahrungsgemäß zahlt (#2759)
    const kontakt = kontakte.get(r.id);
    const erwartet = kontakt && !verhalten.lastschrift.has(r.id) ? erwartung(k, r.dueDate, zahltErfahrungsgemaess(r, verhalten.mediane.get(kontakt.id))) : null;
    const datum = erwartet?.datum ?? (ueberfaellig ? naechsterTag : r.dueDate);
    const rechnung = steuern.get(r.id);
    const steuer =
      rechnung && rechnung.gross !== 0 && k.versteuerung(datum) === "ist" && !k.kleinunternehmer(datum)
        ? roundHalfAwayFromZero((r.open * rechnung.tax) / rechnung.gross)
        : 0;
    return postenAus(r.open, {
      datum,
      text: text(r),
      quelle: { art: "rechnung", id: r.id },
      sicherheit: ueberfaellig ? "geschaetzt" : "erwartet",
      ...(ueberfaellig ? { ueberfaellig: true, faellig: r.dueDate } : {}),
      ...(erwartet ? { zahlungsverhalten: erwartet.zahlungsverhalten } : {}),
      ...(steuer !== 0 ? { steuer: { betrag: steuer, datum, mitZahlung: true as const } } : {}),
      ...(r.open > 0 && kontakt && !kontakt.lastschrift ? { kunde: { id: kontakt.id, name: r.party ?? text(r) } } : {}),
    });
  });
}

/**
 * Skonto-Termin je Beleg, dessen E-Rechnung Skonto anbietet (BT-20) und auf den Haben es ausbuchen darf: die Stufen und
 * die Regel kommen aus der Überweisungsliste (`transferCandidates`), Steuer und Vorsteuerabzug aus dem Beleg
 */
async function skontoJeBeleg(k: Kontext, ids: string[]) {
  if (ids.length === 0) return new Map<string, NonNullable<ReturnType<typeof skontoTermin>>>();
  const kandidaten = (await transferCandidates(ids)).filter((c) => c.skontoTerms.length > 0 && c.documentDate);
  const belege =
    kandidaten.length === 0
      ? []
      : await db
          .select({
            id: schema.documents.id,
            tax: schema.documents.tax,
            gross: schema.documents.gross,
            vorsteuerAbzug: schema.documents.vorsteuerAbzug,
            vorsteuerAnteil: schema.documents.vorsteuerAnteil,
          })
          .from(schema.documents)
          .where(
            inArray(
              schema.documents.id,
              kandidaten.map((c) => c.documentId),
            ),
          );
  const jeBeleg = new Map(belege.map((b) => [b.id, b]));
  return new Map(
    kandidaten.flatMap((c) => {
      const beleg = jeBeleg.get(c.documentId);
      if (!beleg) return [];
      const termin = skontoTermin(
        {
          terms: c.skontoTerms,
          belegdatum: c.documentDate!,
          offen: c.open,
          tax: beleg.tax,
          gross: beleg.gross,
          // Kleinunternehmer ziehen keine Vorsteuer ab, also nimmt das Skonto auch keine zurück
          vorsteuerAnteil: k.kleinunternehmer(k.heute) ? 0 : gespeicherterAnteil(beleg),
        },
        k.heute,
      );
      return termin ? [[c.documentId, termin] as const] : [];
    }),
  );
}

/** Verbindlichkeiten zur Fälligkeit, mit `skonto` zum letzten Tag der höchsten noch laufenden Skontostufe, um das Skonto gekürzt */
async function verbindlichkeiten(k: Kontext, payables: OpenPosition[], skonto: boolean): Promise<LiquiditaetsPosten[]> {
  const termine = skonto
    ? await skontoJeBeleg(
        k,
        payables.map((p) => p.id),
      )
    : new Map();
  return payables.flatMap((p) => {
    const termin = termine.get(p.id);
    const basis = { text: text(p), quelle: { art: "beleg" as const, id: p.id }, sicherheit: "fest" as const };
    // Als Verbindlichkeit positiv: geht ab
    if (!termin || p.open <= 0) return postenAus(-p.open, { ...basis, datum: p.dueDate });
    return postenAus(-(p.open - termin.abzug), {
      ...basis,
      datum: termin.datum,
      skonto: { faellig: p.dueDate, prozent: termin.prozent, abzug: termin.abzug },
      // Das Skonto mindert die Vorsteuer: Die Zahllast steigt (§ 17 Abs. 1 Satz 2 UStG)
      ...(termin.vorsteuer !== 0 ? { steuer: { betrag: termin.vorsteuer, datum: termin.datum } } : {}),
    });
  });
}

/**
 * Offene Posten als Posten der Vorschau; Überfälliges außer Forderungen rückt der Kern auf heute. `skonto`: Verbindlichkeiten
 * zum Skonto-Termin statt zur Fälligkeit (Schalter der Seite, ab Werk aus).
 */
export async function offenePostenPosten(
  k: Kontext,
  { ueberfaellige, skonto = false }: { ueberfaellige: boolean; skonto?: boolean },
): Promise<LiquiditaetsPosten[]> {
  const { receivables, advanceRequests, advanceRefunds, payables, vat } = await openPositions(k.heute);
  const voranmeldungen = vat.flatMap((v) =>
    // Zahllast positiv, Erstattung negativ
    postenAus(-v.open, {
      datum: v.dueDate,
      text: `Umsatzsteuer ${v.number}`,
      quelle: { art: "voranmeldung", id: v.id },
      sicherheit: v.open > 0 ? "fest" : "erwartet",
    }),
  );
  // Im neuen Anzahlungsverfahren der GmbH stehen Rechnungen vor der Leistung als Anforderung und Erstattungen von
  // Anzahlungen getrennt (`advanceOpenPositions`); gezahlt wird beides wie eine Forderung
  const forderungsListe = [...receivables, ...advanceRequests, ...advanceRefunds];
  return [...(await forderungen(k, forderungsListe, ueberfaellige)), ...(await verbindlichkeiten(k, payables, skonto)), ...voranmeldungen];
}
