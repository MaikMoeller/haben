import type { RenderedSheet, RenderJob } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/*
 * Zahlungskonto des Markenprofils außerhalb von Rechnung und Angebot (#245): Vorschau der Fußzeile, Muster der Layouts,
 * freie Auftragsbestätigung und freier Lieferschein zeigen das Konto des Profils wie draftSeller, nicht immer das der
 * Firma. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Zahlungskonto des Markenprofils in Vorschau, Muster und freien Belegen (Postgres, #245)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("./index.ts");
  let layoutMuster: typeof import("./layout-muster.ts").layoutMuster;
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "test-user";
  const FIRMA = { iban: "DE89370400440532013000", bic: "COBADEFFXXX", bank: "Commerzbank" };
  const STUDIO = { iban: "DE02120300000000202051", bic: "BYLADEM1001", bank: "Deutsche Kreditbank", kontoinhaber: "Testfirma Studio" };
  let kontoId: string;
  let studio: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    ({ layoutMuster } = await import("./layout-muster.ts"));
    stammdaten = await import("../stammdaten/index.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate delivery_notes, delivery_note_drafts, order_confirmations, contact_versions, contacts, letterhead_profiles,
      bankverbindungen, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              ${FIRMA.iban}, ${FIRMA.bic}, ${FIRMA.bank})`;
    kontoId = (await stammdaten.createBankverbindung(actor, { bezeichnung: "Studio", ...STUDIO })).id;
    studio = await stammdaten.markenprofilAnlegen(actor, {
      name: "Studio",
      brand: "Muster Studio",
      email: "hallo@studio.example",
      phone: "",
      website: "",
      bankverbindungId: kontoId,
    });
  });

  /** Verkäufer eines freien Belegs: Er nimmt das Standardprofil, hier also Studio */
  const festgeschriebenerVerkaeufer = async (tabelle: "order_confirmations" | "delivery_notes") => {
    const [row] = await sql<{ seller: Record<string, unknown> }[]>`select document -> 'seller' as seller from ${sql(tabelle)}`;
    return row!.seller;
  };

  it("Vorschau der Fußzeile: Spalten und Platzhalter mit dem Konto des Profils, ohne eigenes Konto mit dem der Firma", async () => {
    const mitKonto = await rechnungen.footerPreview(studio);
    expect(mitKonto.values).toMatchObject(STUDIO);
    expect(mitKonto.automatic[1]).toEqual(["Deutsche Kreditbank", "Kontoinhaber Testfirma Studio", "IBAN DE02 1203 0000 0000 2020 51", "BIC BYLADEM1001"]);

    expect((await rechnungen.footerPreview()).values).toMatchObject({ ...FIRMA, kontoinhaber: "Testfirma" });
  });

  it("Muster der Layouts: das Konto des Profils; ändert sich das Konto, entsteht das Muster neu", async () => {
    const render = vi.fn(async (_job: RenderJob): Promise<RenderedSheet> => ({ svg: "<svg />", pages: 1, width: 595, height: 842, ms: 1, missingFonts: [] }));
    const muster = (profil: string | null) => layoutMuster({ kind: "eingebaut", id: "standard" }, undefined, { render }, profil);
    const blatt = () => JSON.stringify(render.mock.lastCall![0].data);

    await muster(studio);
    expect(blatt()).toContain("DE02 1203 0000 0000 2020 51");
    expect(blatt()).not.toContain("DE89 3704 0044 0532 0130 00");
    await muster(null);
    expect(blatt()).toContain("DE89 3704 0044 0532 0130 00");
    expect(render).toHaveBeenCalledTimes(2);

    // Das Profil selbst bleibt gleich, nur die Angaben seines Kontos ändern sich
    await stammdaten.updateBankverbindung(actor, kontoId, { bezeichnung: "Studio", ...STUDIO, bank: "Musterbank Nord" });
    await muster(studio);
    expect(render).toHaveBeenCalledTimes(3);
    expect(blatt()).toContain("Musterbank Nord");
    await muster(studio);
    expect(render).toHaveBeenCalledTimes(3);
  });

  it("freie Auftragsbestätigung: hält das Konto des Standardprofils fest", async () => {
    await stammdaten.markenprofilAlsStandard(actor, studio);
    const { CONTACT_DEFAULTS } = await import("../api/contacts-schemas.ts");
    const { id: contactId } = await stammdaten.createContact(actor, {
      ...CONTACT_DEFAULTS,
      name: "Nordwerk Software GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
    });
    const input = rechnungen.orderConfirmationInputSchema.parse({
      contactId,
      issueDate: "2026-10-05",
      lines: [{ description: "Gestaltung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 }],
    });
    await rechnungen.createOrderConfirmation(actor, input, "2026-10-05", { id: crypto.randomUUID() });
    expect(await festgeschriebenerVerkaeufer("order_confirmations")).toMatchObject({ ...STUDIO, profil: { id: studio, name: "Studio" } });
  });

  it("freier Lieferschein: hält das Konto des Standardprofils fest", async () => {
    await stammdaten.markenprofilAlsStandard(actor, studio);
    const { id } = await rechnungen.createFreeDeliveryNoteDraft(actor, "2026-10-05");
    await rechnungen.updateFreeDeliveryNoteDraft(actor, id, {
      issueDate: "2026-10-05",
      deliveryDate: "2026-10-06",
      note: "",
      deliveryAddress: null,
      contactId: null,
      recipient: { name: "Messebau Nord GmbH", strasse: "Halle 4", plz: "30521", ort: "Hannover", land: "DE" },
      lines: [{ description: "Leihgerät", detail: "", itemNumber: "", quantity: 1_000, unit: "Stk." }],
    });
    await rechnungen.finalizeDeliveryNote(actor, id);
    expect(await festgeschriebenerVerkaeufer("delivery_notes")).toMatchObject({ ...STUDIO, profil: { id: studio, name: "Studio" } });
  });
});
