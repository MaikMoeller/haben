import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Ersatz einer Rechnung zur Auftragsbestätigung, deren Leistung seit dem Storno über die Bestätigung neu berechnet ist (#4077) */
describe.skipIf(!testDatabaseUrl)("Ersatzrechnung nach Neuberechnung über die Auftragsbestätigung (Postgres)", () => {
  let r: typeof import("./index.ts");
  let sammel: typeof import("./delivery-notes-invoice.ts");
  let confirmations: typeof import("./order-confirmations.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  const heute = "2026-10-30";
  let contactId: string;

  type Zeitraum = { serviceFrom: string; serviceTo: string };
  const oktober: Zeitraum = { serviceFrom: "2026-10-01", serviceTo: "2026-10-31" };
  const november: Zeitraum = { serviceFrom: "2026-11-01", serviceTo: "2026-11-30" };
  const eins = (quantity: number) => [{ position: 1, quantity }];

  const bestaetigung = async (quantity: number, extra: Partial<Zeitraum> = {}, positionen = 1) =>
    (
      await confirmations.createOrderConfirmation(
        actor,
        confirmations.directConfirmationSchema.parse({
          contactId,
          issueDate: "2026-10-01",
          lines: Array.from({ length: positionen }, () => ({ description: "Steuergerät SG-200", quantity, unit: "Stk.", unitPrice: 25_000, taxRate: 1900 })),
          ...extra,
        }),
        heute,
        { id: crypto.randomUUID() },
      )
    ).confirmation.id;
  const geliefert = async (confirmationId: string, tag: string, quantity: number) => {
    const draft = await r.createDeliveryNoteDraft(actor, confirmationId, tag, { deliveryDate: tag, lines: eins(quantity) as never });
    return r.finalizeDeliveryNote(actor, draft.id);
  };
  const aendern = async (id: string, change: Partial<Zeitraum> & { quantity?: number }) => {
    const { draftInputOf } = await import("./external-reference.ts");
    const { invoice, lines } = (await r.getInvoice(id))!;
    const { quantity, ...zeitraum } = change;
    const input = draftInputOf(invoice, lines);
    return r.updateDraft(actor, id, { ...input, ...zeitraum, lines: input.lines.map((line) => ({ ...line, quantity: quantity ?? line.quantity })) });
  };
  const fest = (id: string) => r.finalizeInvoice(actor, id, kleinunternehmerStand);
  /** Entwurf an der Bestätigung, ohne Menge über alles Offene */
  const entwurf = (confirmationId: string, quantity?: number) =>
    r.confirmationToInvoice(actor, confirmationId, heute, quantity === undefined ? {} : { quantities: eins(quantity) });
  const berechnet = async (confirmationId: string, quantity?: number, zeitraum?: Partial<Zeitraum>) => {
    const draft = await entwurf(confirmationId, quantity);
    if (zeitraum) await aendern(draft.id, zeitraum);
    return fest(draft.id);
  };
  const geliefertes = async (confirmationId: string) => fest((await r.confirmationToInvoice(actor, confirmationId, heute, { scope: "geliefert" })).id);
  const ausLieferschein = async (id: string) => fest((await sammel.deliveryNotesToInvoice(actor, [id], heute)).id);
  /** Korrigiert das Lieferdatum eines Lieferscheins über 4 Stück */
  const neuesLieferdatum = async (id: string, tag: string) => {
    const k = await r.correctDeliveryNote(actor, id, heute);
    await r.updateDeliveryNoteDraft(actor, k.id, { issueDate: heute, deliveryDate: tag, note: "", lines: eins(4_000) } as never);
    return r.finalizeDeliveryNote(actor, k.id);
  };
  const storno = (id: string) => r.cancelInvoice(actor, id, heute);
  const ersatz = (id: string) => r.copyInvoice(actor, id, heute, { replacement: true });
  const meldung = (number: string | null) => `Die Leistung ist seit dem Storno schon über die Auftragsbestätigung auf Rechnung ${number} berechnet`;

  beforeAll(async () => {
    sql = await setupTestDb();
    r = await import("./index.ts");
    sammel = await import("./delivery-notes-invoice.ts");
    confirmations = await import("./order-confirmations.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(sql)`truncate delivery_notes, delivery_note_drafts, order_confirmations, invoices, invoice_number_counters, journal_lines, journal_entries,
      contact_versions, contacts, company, order_confirmation_number_counters, delivery_note_number_counters cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 123456', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    const kunde = { kundennummer: "", name: "Nordwerk Software GmbH", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    contactId = (await contacts.createContact(actor, { ...kunde, email: "einkauf@example.com", ustId: "", iban: "", leitwegId: "", defaultFormat: null })).id;
  });

  describe("gesperrt", () => {
    it.each([
      { fall: "alles, alles neu", erste: 10_000, neu: 10_000 },
      { fall: "Teilmenge, dieselbe neu", erste: 4_000, neu: 4_000 },
      { fall: "Teilmenge, weniger neu", erste: 4_000, neu: 1_000 },
      { fall: "Teilmenge, alles neu", erste: 4_000, neu: 10_000 },
      { fall: "alles, eine Teilmenge neu", erste: 10_000, neu: 4_000 },
    ])(
      "$fall: beim Anlegen, auch neben einem Entwurf; nach dem Storno der neuen Rechnung geht der Ersatz",
      async ({ erste, neu }) => {
        const a = await bestaetigung(10_000);
        const original = await berechnet(a, erste);
        await storno(original.id);
        const draft = await entwurf(a, neu);
        await expect(ersatz(original.id)).rejects.toThrow("über die Auftragsbestätigung auf einem Rechnungsentwurf berechnet");
        const zweite = await fest(draft.id);
        await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
        await storno(zweite.id);
        expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: erste * 25 });
      },
      30_000,
    );

    it("beim Festschreiben, wenn die Neuberechnung nach dem Entwurf des Ersatzes entstand", async () => {
      const a = await bestaetigung(10_000);
      const original = await berechnet(a);
      await storno(original.id);
      const ersatzentwurf = await ersatz(original.id);
      const zweite = await berechnet(a, 10_000);
      await expect(fest(ersatzentwurf.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("Entwurf über den Rest bestand schon vor dem Storno und nimmt danach alles auf", async () => {
      const a = await bestaetigung(10_000);
      const original = await berechnet(a, 4_000);
      const rest = await entwurf(a);
      await storno(original.id);
      await aendern(rest.id, { quantity: 10_000 });
      const zweite = await fest(rest.id);
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("Teillieferung neu berechnet, auch mit korrigiertem Lieferdatum", async () => {
      for (const korrigiert of [false, true]) {
        const a = await bestaetigung(10_000);
        const ls = await geliefert(a, "2026-10-05", 4_000);
        const original = await geliefertes(a);
        await storno(original.id);
        if (korrigiert) await neuesLieferdatum(ls.id, "2026-10-06");
        const zweite = await geliefertes(a);
        await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
      }
    }, 30_000);

    it.each([
      { fall: "alles geliefert, Teilmenge und dieselbe neu", lieferung: 10_000, erste: 4_000, neu: 4_000, zeitraum: undefined },
      { fall: "alles geliefert, beide mit demselben Leistungszeitraum", lieferung: 10_000, erste: 4_000, neu: 4_000, zeitraum: oktober },
      { fall: "alles geliefert, danach der Rest", lieferung: 10_000, erste: 4_000, neu: 6_000, zeitraum: undefined },
      { fall: "teils im Voraus, danach das Gelieferte", lieferung: 4_000, erste: 5_000, neu: 4_000, zeitraum: undefined },
    ])(
      "$fall",
      async ({ lieferung, erste, neu, zeitraum }) => {
        const a = await bestaetigung(10_000);
        await geliefert(a, "2026-10-05", lieferung);
        const original = await berechnet(a, erste, zeitraum);
        await storno(original.id);
        const zweite = await berechnet(a, neu, zeitraum);
        await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
      },
      30_000,
    );

    it("Teillieferung neu berechnet, während eine zweite offen ist", async () => {
      const a = await bestaetigung(20_000);
      await geliefert(a, "2026-10-05", 4_000);
      const original = await geliefertes(a);
      await storno(original.id);
      await geliefert(a, "2026-10-12", 6_000);
      const zweite = await berechnet(a, 4_000);
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("Vorausrechnung neben der Rechnung aus dem Lieferschein neu berechnet: Die Meldung nennt die Neuberechnung", async () => {
      const a = await bestaetigung(10_000);
      const ls = await geliefert(a, "2026-10-05", 4_000);
      const voraus = await berechnet(a, 6_000);
      await storno(voraus.id);
      await ausLieferschein(ls.id);
      const zweite = await berechnet(a, 6_000);
      await expect(ersatz(voraus.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("eigener Leistungszeitraum nur auf der neuen Rechnung", async () => {
      const a = await bestaetigung(12_000);
      const original = await berechnet(a, 1_000);
      await storno(original.id);
      const zweite = await berechnet(a, 1_000, november);
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("alles mit berichtigtem Leistungszeitraum neu berechnet: Zusammen wäre es mehr als bestätigt", async () => {
      const a = await bestaetigung(10_000, oktober);
      const original = await berechnet(a);
      await storno(original.id);
      const zweite = await berechnet(a, 10_000, november);
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it("im Voraus für Oktober berechnet, im November geliefert und so neu berechnet", async () => {
      const a = await bestaetigung(10_000, oktober);
      const original = await berechnet(a, 4_000);
      await storno(original.id);
      await geliefert(a, "2026-11-03", 4_000);
      const zweite = await geliefertes(a);
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);

    it.each(["korrigiert", "storniert und neu geschrieben"])(
      "Lieferschein nach der Neuberechnung mit anderem Lieferdatum %s",
      async (weg) => {
        const a = await bestaetigung(10_000, oktober);
        const original = await berechnet(a, 4_000);
        await storno(original.id);
        const ls = await geliefert(a, "2026-11-03", 4_000);
        // Mit Zeitraum statt „Nur Geliefertes“: So lässt sich der Lieferschein danach noch stornieren
        const zweite = await berechnet(a, 4_000, { serviceFrom: "2026-11-03", serviceTo: "2026-11-03" });
        if (weg === "korrigiert") await neuesLieferdatum(ls.id, "2026-11-04");
        else {
          await r.cancelDeliveryNote(actor, ls.id, heute);
          await geliefert(a, "2026-11-04", 4_000);
        }
        await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
      },
      30_000,
    );

    it("beide storniert, die ältere ersetzt: die neuere war nur als Entwurf neben ihr", async () => {
      const a = await bestaetigung(10_000);
      const alt = await berechnet(a);
      const neu = await entwurf(a, 10_000);
      await storno(alt.id);
      await fest(neu.id);
      await storno(neu.id);
      const ersetzt = await fest((await ersatz(alt.id)).id);
      await expect(ersatz(neu.id)).rejects.toThrow(meldung(ersetzt.number));
    }, 30_000);

    it("neben dem offenen Entwurf eines Ersatzes für eine andere Rechnung", async () => {
      const a = await bestaetigung(10_000);
      const alt = await berechnet(a);
      const neu = await entwurf(a, 10_000);
      await storno(alt.id);
      await fest(neu.id);
      await storno(neu.id);
      await ersatz(alt.id);
      await expect(ersatz(neu.id)).rejects.toThrow("auf einem Rechnungsentwurf berechnet");
    }, 30_000);

    it("Leistungszeiträume teilen einen Tag", async () => {
      const a = await bestaetigung(12_000);
      const original = await berechnet(a, 1_000, oktober);
      await storno(original.id);
      const zweite = await berechnet(a, 1_000, { serviceFrom: "2026-10-31", serviceTo: "2026-11-30" });
      await expect(ersatz(original.id)).rejects.toThrow(meldung(zweite.number));
    }, 30_000);
  });

  describe("geht weiter", () => {
    it("ohne Neuberechnung, auch neben dem vor dem Storno berechneten Rest", async () => {
      const a = await bestaetigung(10_000);
      const original = await berechnet(a, 4_000);
      await berechnet(a);
      await storno(original.id);
      expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 100_000 });
    }, 30_000);

    it("Rest als Entwurf vor dem Storno angelegt und erst danach festgeschrieben, auch neben einer gelieferten Menge", async () => {
      for (const mitLieferung of [false, true]) {
        const a = await bestaetigung(10_000);
        if (mitLieferung) await geliefert(a, "2026-10-05", 4_000);
        const original = await berechnet(a, 4_000);
        const rest = await entwurf(a);
        await storno(original.id);
        await fest(rest.id);
        expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 100_000 });
      }
    }, 30_000);

    it("zwei Rechnungen storniert: beide lassen sich ersetzen", async () => {
      const a = await bestaetigung(10_000);
      const eine = await berechnet(a, 4_000);
      const andere = await berechnet(a);
      await storno(eine.id);
      await storno(andere.id);
      await fest((await ersatz(andere.id)).id);
      expect(await fest((await ersatz(eine.id)).id)).toMatchObject({ net: 100_000 });
    }, 30_000);

    it("andere Position der Bestätigung seit dem Storno berechnet", async () => {
      const a = await bestaetigung(10_000, {}, 2);
      const original = await berechnet(a, 10_000);
      await storno(original.id);
      await fest((await r.confirmationToInvoice(actor, a, heute, { quantities: [{ position: 2, quantity: 10_000 }] })).id);
      expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 250_000 });
    }, 30_000);

    it("nächster Monat mit eigenem Leistungszeitraum berechnet, auch nach einer Lieferung im ersten", async () => {
      for (const mitLieferung of [false, true]) {
        const a = await bestaetigung(12_000);
        if (mitLieferung) await geliefert(a, "2026-10-05", 1_000);
        const original = await berechnet(a, 1_000, oktober);
        await storno(original.id);
        await berechnet(a, 1_000, november);
        expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 25_000 });
      }
    }, 30_000);

    it.each([
      { fall: "früherer Monat", erster: november, zweiter: oktober },
      { fall: "nächster Monat, beide nur mit Beginn", erster: { serviceFrom: "2026-10-01" }, zweiter: { serviceFrom: "2026-11-01" } },
    ])(
      "$fall berechnet",
      async ({ erster, zweiter }) => {
        const a = await bestaetigung(12_000);
        const original = await berechnet(a, 1_000, erster);
        await storno(original.id);
        await berechnet(a, 1_000, zweiter);
        expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 25_000 });
      },
      30_000,
    );

    it("nächster Monat berechnet, darin ist nur eine andere Position geliefert", async () => {
      const a = await bestaetigung(12_000, {}, 2);
      const original = await berechnet(a, 1_000, oktober);
      await storno(original.id);
      const tag = "2026-11-10";
      const ls = await r.createDeliveryNoteDraft(actor, a, tag, { deliveryDate: tag, lines: [{ position: 2, quantity: 1_000 }] as never });
      await r.finalizeDeliveryNote(actor, ls.id);
      await berechnet(a, 1_000, november);
      expect(await fest((await ersatz(original.id)).id)).toMatchObject({ net: 25_000 });
    }, 30_000);

    it("Ersatz des Ersatzes neben einem liegen gebliebenen zweiten Entwurf zur ersten Rechnung", async () => {
      const a = await bestaetigung(10_000);
      const erste = await berechnet(a);
      await storno(erste.id);
      await ersatz(erste.id);
      const zweite = await fest((await ersatz(erste.id)).id);
      await storno(zweite.id);
      expect(await fest((await ersatz(zweite.id)).id)).toMatchObject({ net: 250_000 });
    }, 30_000);

    it("Vorausrechnung über den Rest, die Lieferung davor seit dem Storno aus dem Lieferschein berechnet", async () => {
      const a = await bestaetigung(10_000);
      const ls = await geliefert(a, "2026-10-05", 4_000);
      const voraus = await berechnet(a, 6_000);
      await storno(voraus.id);
      await ausLieferschein(ls.id);
      expect(await fest((await ersatz(voraus.id)).id)).toMatchObject({ net: 150_000 });
    }, 30_000);
  });
});
