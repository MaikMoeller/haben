import type { Browser } from "@playwright/test";
import { currentDay, day } from "../daten.ts";
import { receiptJpeg } from "../belegbild.ts";
import { dkb } from "../einrichtung.ts";
import { SUPPLIER_IBAN } from "./stammdaten.ts";

/** Kopf und Spalten eines DKB-Kontoauszugs für das Girokonto; `kontostand` als Zeile darunter, wenn angegeben */
function dkbCsv(zeilen: string[][], kontostand?: string): string {
  return (
    "\ufeff" +
    `"Girokonto";"DE45 1203 0000 1234 5678 90"\n""\n` +
    (kontostand ? `"Kontostand vom ${dkb(day(0))}:";"${kontostand}"\n""\n` : "") +
    `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
    zeilen.map((zeile) => zeile.map((v) => `"${v}"`).join(";")).join("\n") +
    "\n"
  );
}

/** Eine Buchung im Kontoauszug: Datum, von, an, Zweck, Art, Betrag, IBAN der Gegenseite und Kundenreferenz */
const umsatz = (datum: string, von: string, an: string, zweck: string, art: string, betrag: string, iban = SUPPLIER_IBAN, referenz = "") => [
  dkb(datum),
  dkb(datum),
  "Gebucht",
  von,
  an,
  zweck,
  art,
  iban,
  betrag,
  "",
  "",
  referenz,
];

/** Kontoauszug einlesen wie „Datei importieren“ auf /bank */
export async function kontoauszug(actor: string, dateiname: string, zeilen: string[][], kontostand?: string): Promise<void> {
  const { importStatement } = await import("../../src/server/modules/bank/index.ts");
  await importStatement(actor, { bytes: new TextEncoder().encode(dkbCsv(zeilen, kontostand)), filename: dateiname }, null);
}

/** Die ID des Umsatzes mit diesem Verwendungszweck */
export async function umsatzMitZweck(zweck: string): Promise<{ id: string; amount: number }> {
  const { db, schema } = await import("../../src/server/db/index.ts");
  const { eq } = await import("drizzle-orm");
  const [treffer] = await db
    .select({ id: schema.bankTransactions.id, amount: schema.bankTransactions.amount })
    .from(schema.bankTransactions)
    .where(eq(schema.bankTransactions.purpose, zweck));
  if (!treffer) throw new Error(`Kein Umsatz „${zweck}“`);
  return treffer;
}

/** Mobilfunkbeleg von Funknetz Mobil: hochladen, kontieren (Telefon, 38,57 € netto) und buchen. Gibt die ID zurück */
export async function mobilfunkBelegBuchen(actor: string, browser: Browser, funknetz: string): Promise<string> {
  const { bookDocument, updateDocument, uploadDocument } = await import("../../src/server/modules/belege/index.ts");
  const { mitKontierung } = await import("../../src/server/modules/belege/test-kontierung.ts");
  const { id } = await uploadDocument(actor, { bytes: await receiptJpeg(browser), filename: "mobilfunk.jpg" });
  await updateDocument(
    actor,
    id,
    mitKontierung({
      supplierName: "Funknetz Mobil GmbH",
      supplierUstId: "",
      supplierContactId: funknetz,
      invoiceNumber: "MF-0815",
      documentDate: day(-9),
      dueDate: null,
      category: "telefon",
      payment: "bank",
      note: "",
      amounts: [{ taxRate: 1900, net: 3857, tax: 733 }],
    }),
  );
  await bookDocument(actor, id);
  return id;
}

/**
 * Girokonto ohne Abruf, SEPA-Überweisung des Mobilfunkbelegs, dann der Kontoauszug mit den Zahlungen der Kunden Nordwerk und
 * Alpenblick und der Abbuchung des Belegs, alle drei zugeordnet; die Zahlung von Rheinpixel bleibt offen (wie app.spec.ts)
 */
export async function girokontoUndZahlungen(actor: string, beleg: string, rechnungen: Record<string, string>): Promise<void> {
  const { allocate, createAccount, createSepaTransfer } = await import("../../src/server/modules/bank/index.ts");
  const konto = await createAccount(actor, { name: "Girokonto", iban: "DE45 1203 0000 1234 5678 90" });
  await createSepaTransfer(actor, { bankAccountId: konto.id, executionDate: currentDay(), items: [{ documentId: beleg, skonto: false }] });
  const { db, schema } = await import("../../src/server/db/index.ts");
  const [ueberweisung] = await db.select({ endToEndId: schema.sepaTransferItems.endToEndId }).from(schema.sepaTransferItems);
  await kontoauszug(
    actor,
    "dkb.csv",
    [
      umsatz(day(-1), "Rheinpixel GmbH", "Max Mustermann", "Rechnung Wartung", "Eingang", "1.725,50"),
      // Die DKB nennt die EndToEndId der Überweisung als Kundenreferenz
      umsatz(day(-6), "Max Mustermann", "Funknetz Mobil GmbH", "Mobilfunk MF-0815", "Ausgang", "-45,90", SUPPLIER_IBAN, ueberweisung!.endToEndId),
      umsatz(day(-8), "Alpenblick Media AG", "Max Mustermann", "Rechnung Beratung", "Eingang", "3.724,70"),
      umsatz(day(-25), "Nordwerk Software GmbH", "Max Mustermann", "Rechnung Softwareentwicklung", "Eingang", "10.852,80"),
    ],
    "16.257,10 €",
  );
  for (const [zweck, kunde] of [
    ["Rechnung Softwareentwicklung", "Nordwerk Software GmbH"],
    ["Rechnung Beratung", "Alpenblick Media AG"],
  ] as const) {
    const { id, amount } = await umsatzMitZweck(zweck);
    await allocate(actor, { kind: "invoice", transactionId: id, invoiceId: rechnungen[kunde]!, amount });
  }
  const abbuchung = await umsatzMitZweck("Mobilfunk MF-0815");
  await allocate(actor, { kind: "document", transactionId: abbuchung.id, documentId: beleg, amount: abbuchung.amount });
}

export { umsatz };
