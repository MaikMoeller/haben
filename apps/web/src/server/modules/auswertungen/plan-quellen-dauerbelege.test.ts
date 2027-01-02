import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { nachts } from "../../test-kombinationen.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import {
  actor,
  beleg,
  belege,
  datei,
  dauerzeile,
  eingabe,
  kurz,
  laufUndBuchen,
  MONATE,
  planUmgebung,
  reset,
  sql,
  stammdaten,
  summe,
  vertrag,
  vorschlag,
  zaehlt,
} from "./test-plan-quellen.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/* Termine, Pausen, Rhythmus und von Hand ersetzte Belege (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Dauerbelege im Plan (Postgres, #1611)", () => {
  planUmgebung(uhr);

  nachts("pausiert und fortgesetzt: Monate der Pause im laufenden Jahr kosten nichts", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    const { id } = await vertrag({ nextDate: "2027-01-03" });
    uhr.heute = "2027-02-20";
    await laufUndBuchen();
    await belege.setDauerbelegStatus(actor, id, "pausieren", "2027-02-20");
    uhr.heute = "2027-07-20";
    await belege.setDauerbelegStatus(actor, id, "fortsetzen", "2027-07-20");
    // Ein anderer Vermieter und ein ganz anderer Betrag sind kein Ersatz
    await beleg("2027-04-05", 82_050, "Lagerhaus Süd");
    await beleg("2027-05-05", 20_000, "Hafen Immobilien");
    const zeile = (await vorschlag()).find((z) => z.herkunft === "dauerbeleg")!;
    expect(zeile.betraege).toEqual([82_050, 82_050, 0, 0, 0, 0, 0, 82_050, 82_050, 82_050, 82_050, 82_050]);
  });

  it("stornierter und von Hand ersetzter Beleg eines Dauerbelegs zählt nicht doppelt", async () => {
    await reset();
    await vertrag({ nextDate: "2026-01-03" });
    uhr.heute = "2026-12-20";
    await laufUndBuchen();
    const [d] = await sql`select id from documents where document_date = '2026-12-03'`;
    const { cancelDocument } = await import("../belege/cancellation.ts");
    await cancelDocument(actor, d!.id as string, { reason: "falsche Datei", allocationIds: [] } as never, "2026-12-20");
    await beleg("2026-12-03", 82_050, "Hafen Immobilien");
    uhr.heute = "2027-01-02";
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  });

  nachts(
    "beendet, mit älteren Belegen von vor der Vorlage: der Vertrag zählt nicht weiter",
    async () => {
      await reset();
      for (const monat of MONATE.slice(0, 9)) await beleg(`2026-${monat}-03`, 82_050, "Hafen Immobilien");
      await vertrag({ endDate: "2026-12-31" });
      await laufUndBuchen();
      expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual([]);
    },
    60_000,
  );

  it("laufendes Jahr: schon angelegte Belege der Vorlage zählen mit ihren Terminen", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-04-20";
    await vertrag({ nextDate: "2027-02-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set start_date = null`;
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual([`raum dauerbeleg Büromiete ${11 * 82_050}`]);
  }, 60_000);

  it("laufendes Jahr: Termine seit Vertragsbeginn zählen auch vor dem ersten angelegten Beleg und ganz ohne Beleg", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    uhr.heute = "2027-04-20";
    await vertrag({ nextDate: "2027-03-03" });
    const { id } = await vertrag({ name: "Lager", nextDate: "2027-05-03" });
    await laufUndBuchen();
    await sql`update recurring_documents set start_date = '2027-01-03'`;
    expect((await sql`select count(*)::int as n from documents where recurring_document_id = ${id}`)[0]!.n).toBe(0);
    const zeilen = (await vorschlag()).filter((z) => z.herkunft === "dauerbeleg");
    expect(kurz(zeilen)).toEqual([`raum dauerbeleg Büromiete ${12 * 82_050}`, `raum dauerbeleg Lager ${12 * 82_050}`]);
  }, 60_000);

  nachts(
    "Entwurf des Dauerbelegs gelöscht und durch die echte Rechnung ersetzt (jährlich): der Betrag bleibt im Plan",
    async () => {
      await reset();
      uhr.heute = "2026-01-20";
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await vertrag({ nextDate: "2026-01-10", recurrence: "P1Y" });
      await laufUndBuchen();
      uhr.heute = "2027-02-01";
      await belege.runDueDauerbelege(uhr.heute);
      const [d] = await sql`select id from documents where status = 'neu'`;
      await belege.deleteDocument(actor, d!.id as string);
      await beleg("2027-01-12", 82_050, "Hafen Immobilien");
      expect(kurz((await vorschlag()).filter((z) => z.kostenart === "raum" && !z.ausgenommen))).toEqual(["raum dauerbeleg Büromiete 82050"]);
    },
    60_000,
  );

  nachts(
    "monatlich, ein Entwurf gelöscht und von Hand ersetzt: zwölf Mieten",
    async () => {
      await reset();
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await vertrag({ nextDate: "2027-01-03" });
      uhr.heute = "2027-03-20";
      await belege.runDueDauerbelege(uhr.heute);
      const [d] = await sql`select id from documents where document_date = '2027-02-03'`;
      await belege.deleteDocument(actor, d!.id as string);
      await laufUndBuchen();
      await beleg("2027-02-05", 82_050, "Hafen Immobilien");
      expect(summe((await dauerzeile())!.betraege)).toBe(12 * 82_050);
    },
    60_000,
  );

  nachts(
    "alle zwei Wochen, nächster Termin um zwei Tage verschoben: schon angelegte Belege zählen weiter",
    async () => {
      await reset();
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { id } = await vertrag({ nextDate: "2027-01-04", recurrence: "P2W" });
      uhr.heute = "2027-06-15";
      await laufUndBuchen();
      const vorher = summe((await dauerzeile())!.betraege);
      expect(vorher).toBe(26 * 82_050);
      // Nächster Termin wäre Montag, der 21. Juni; künftig mittwochs
      await belege.updateDauerbeleg(actor, id, eingabe({ recurrence: "P2W", nextDate: "2027-06-23" }), null);
      expect(summe((await dauerzeile())!.betraege)).toBe(vorher);
    },
    60_000,
  );

  it("nächster Termin im Monat eines angelegten Belegs: der Monat zählt einmal", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-03-10";
    await laufUndBuchen();
    await belege.updateDauerbeleg(actor, id, eingabe({ nextDate: "2027-03-20" }), null);
    expect(summe((await dauerzeile())!.betraege)).toBe(12 * 82_050);
  }, 60_000);

  nachts(
    "gelöschter Entwurf, echte Rechnung vom selben Kontakt mit anders geschriebenem Namen: der Betrag bleibt im Plan",
    async () => {
      await reset();
      uhr.heute = "2026-01-20";
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { id: kontakt } = await stammdaten.createContact(actor, {
        ...{ kundennummer: "", name: "Hafen Immobilien", strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE", email: "a@b.example" },
        ...{ ustId: "", iban: "", leitwegId: "", defaultFormat: null },
      });
      await sql`update contacts set is_supplier = true where id = ${kontakt}`;
      await vertrag({ nextDate: "2026-01-10", recurrence: "P1Y", supplierContactId: kontakt });
      await laufUndBuchen();
      uhr.heute = "2027-02-01";
      await belege.runDueDauerbelege(uhr.heute);
      const [d] = await sql`select id from documents where status = 'neu'`;
      await belege.deleteDocument(actor, d!.id as string);
      const { id } = await belege.uploadDocument(actor, datei("Echte Rechnung"));
      await belege.updateDocument(
        actor,
        id,
        mitKontierung({
          ...{
            supplierName: "Hafen Immobilien GmbH",
            supplierUstId: "",
            supplierContactId: kontakt,
            invoiceNumber: "R1",
            documentDate: "2027-01-12",
            dueDate: null,
          },
          ...{ category: "miete", payment: "privat", note: "", privateShare: 0, reverseCharge: null },
          amounts: [{ taxRate: 1900, net: 82_050, tax: 15_590 }],
        }),
      );
      await belege.bookDocument(actor, id);
      expect(kurz((await vorschlag()).filter((z) => z.kostenart === "raum"))).toEqual(["raum dauerbeleg Büromiete 82050"]);
    },
    60_000,
  );

  it("Datum eines angelegten Belegs geändert: er zählt in dessen Monat, wie gebucht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-03-10";
    await belege.runDueDauerbelege(uhr.heute);
    await sql`update documents set document_date = '2027-04-01' where document_date = '2027-03-04'`;
    await laufUndBuchen();
    expect((await dauerzeile())!.betraege.map((b) => b! / 82_050)).toEqual([1, 1, 0, 2, 1, 1, 1, 1, 1, 1, 1, 1]);
  }, 60_000);

  it("Rhythmus im laufenden Jahr geändert: angelegte Belege und künftige Termine zählen", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-06-15";
    await laufUndBuchen();
    await belege.updateDauerbeleg(actor, id, eingabe({ recurrence: "P3M", nextDate: "2027-09-04" }), null);
    expect((await dauerzeile())!.betraege.map((b) => (b ? 1 : 0))).toEqual([1, 1, 1, 1, 1, 1, 0, 0, 1, 0, 0, 1]);
  }, 60_000);

  it("Pause bei zwei Wochen: aus der Pause kommt nichts", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04", recurrence: "P2W" });
    uhr.heute = "2027-02-20";
    await laufUndBuchen();
    await belege.setDauerbelegStatus(actor, id, "pausieren", uhr.heute);
    uhr.heute = "2027-07-20";
    await belege.setDauerbelegStatus(actor, id, "fortsetzen", uhr.heute);
    expect((await dauerzeile())!.betraege.slice(0, 8).map((b) => b! / 82_050)).toEqual([2, 2, 0, 0, 0, 0, 0, 3]);
  }, 60_000);

  nachts(
    "letztes Jahr als Planjahr, Vorlage beginnt erst danach: von Hand gebuchtes Vorjahr bleibt",
    async () => {
      await reset();
      for (const m of MONATE) await beleg(`2025-${m}-03`, 82_050, "Hafen Immobilien");
      await vertrag({ nextDate: "2027-01-03" });
      await laufUndBuchen();
      expect(kurz((await vorschlag(2026)).filter((z) => !z.ausgenommen))).toEqual([`raum vorjahr ${12 * 82_050}`]);
    },
    60_000,
  );

  nachts(
    "Vorlage beginnt erst nach dem nächsten Planjahr: das Vorjahr bleibt",
    async () => {
      await reset();
      uhr.heute = "2026-12-30";
      for (const m of MONATE) await beleg(`2026-${m}-03`, 82_000, "Hafen Immobilien");
      await vertrag({ nextDate: "2028-01-03" });
      uhr.heute = "2027-01-20";
      expect(kurz((await vorschlag()).filter((z) => !z.ausgenommen))).toEqual([`raum vorjahr ${12 * 82_000}`]);
    },
    60_000,
  );
});
