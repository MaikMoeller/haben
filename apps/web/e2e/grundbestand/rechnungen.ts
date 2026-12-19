import { INVOICES } from "../einrichtung.ts";

/** „1.450,00“ in Cent, „96“ in Tausendstel: so, wie der Editor die Felder liest */
const cent = (betrag: string) => Math.round(Number(betrag.replace(/\./g, "").replace(",", ".")) * 100);
const tausendstel = (menge: string) => Math.round(Number(menge.replace(",", ".")) * 1000);

/**
 * Die drei Rechnungen aus INVOICES wie rechnungFestschreiben() in e2e/einrichtung.ts: Entwurf mit den Vorgaben des Editors
 * (newDraftDefaults), dann festschreiben. `kunden` nach Namen, wie kontakteAnlegen() sie zurückgibt; die Rechnungen ebenso.
 */
export async function rechnungenFestschreiben(actor: string, kunden: Record<string, string>): Promise<Record<string, string>> {
  const { createDraft, draftSchema, finalizeInvoice, newDraftDefaults } = await import("../../src/server/modules/rechnungen/index.ts");
  const { kleinunternehmerStand } = await import("../../src/server/modules/auswertungen/index.ts");
  const { today } = await import("../../src/server/today.ts");
  const ids: Record<string, string> = {};
  for (const rechnung of INVOICES) {
    const kunde = rechnung.customer.split(" · ")[0]!;
    const vorgaben = await newDraftDefaults(today());
    const [zeile] = vorgaben.lines;
    const entwurf = draftSchema.parse({
      ...vorgaben,
      contactId: kunden[kunde],
      issueDate: rechnung.date,
      lines: rechnung.lines.map(([description, menge, preis]) => ({ ...zeile, description, quantity: tausendstel(menge), unitPrice: cent(preis) })),
    });
    const { id } = await createDraft(actor, entwurf);
    await finalizeInvoice(actor, id, kleinunternehmerStand);
    ids[kunde] = id;
  }
  return ids;
}

/** Zahlungserinnerung für die erste überfällige Rechnung im Mahnwesen, mit 5,00 € Gebühr und den Vorgabetexten */
export async function mahnungErstellen(actor: string): Promise<void> {
  const { createDunning, dunningDraft, overdueInvoices } = await import("../../src/server/modules/rechnungen/index.ts");
  const { today } = await import("../../src/server/today.ts");
  const [erste] = (await overdueInvoices(today())).filter((r) => r.nextLevel === 1);
  if (!erste) throw new Error("Keine überfällige Rechnung für die Mahnung");
  const entwurf = (await dunningDraft(erste.id, today()))!;
  await createDunning(
    actor,
    {
      invoiceId: erste.id,
      level: 1,
      dueDate: entwurf.dueDate,
      fee: 500,
      flatFee: false,
      interest: null,
      intro: entwurf.texts[1].intro,
      closing: entwurf.texts[1].closing,
    },
    today(),
  );
}
