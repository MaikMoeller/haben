import { bwaZeitraum, WIRTSCHAFTSJAHR_KALENDERJAHR } from "@haben/core";
import { describe, expect, it, vi } from "vitest";
import { altbestandSchreiben, ohneTrigger, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";
import type { DauerbelegInput } from "../belege/index.ts";
import {
  actor,
  auswertungen,
  beleg,
  belege,
  dauerzeile,
  eingabe,
  kurz,
  laufUndBuchen,
  MONATE,
  planUmgebung,
  reset,
  sql,
  vertrag,
  vorschlag,
} from "./test-plan-quellen.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/* Ein angelegter Beleg zählt mit seinem eigenen Betrag, nicht mit dem der Vorlage (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Beträge angelegter Belege im Plan (Postgres, #1611)", () => {
  planUmgebung(uhr);

  it("Kleinbetragsrechnung: die Vorsteuer ist kein Aufwand", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({
      nextDate: "2027-05-03",
      recurrence: "P1Y",
      taxShown: false,
      kleinbetrag: true,
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900, category: "miete" }],
    });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 10000"]);
  }, 60_000);

  it("ohne Vorsteuerabzug zählt der Dauerbeleg brutto", async () => {
    await reset();
    await sql`update company set ohne_vorsteuerabzug = true`;
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-05-03", recurrence: "P1Y" });
    expect(kurz((await vorschlag()).filter((z) => z.herkunft === "dauerbeleg"))).toEqual(["raum dauerbeleg Büromiete 97640"]);
  }, 60_000);

  for (const status of ["gebucht", "offen"] as const)
    it(`Preis im laufenden Jahr geändert: Angelegte Belege behalten ihren Betrag (${status})`, async () => {
      await reset();
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      const { id } = await vertrag({ nextDate: "2027-01-04" });
      uhr.heute = "2027-03-10";
      if (status === "gebucht") await laufUndBuchen();
      else await belege.runDueDauerbelege(uhr.heute);
      const teurer = { nextDate: "2027-04-04", amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] };
      await belege.updateDauerbeleg(actor, id, eingabe(teurer as Partial<DauerbelegInput>), null);
      expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i < 3 ? 82_050 : 90_000)));
    }, 60_000);

  it("angelegter Beleg mit anderer Kategorie, Privatanteil und ohne Vorsteuerabzug zählt wie gebucht", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    uhr.heute = "2027-01-20";
    await belege.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await belege.updateDocument(
      actor,
      d!.id as string,
      mitKontierung({
        ...{ supplierName: "Hafen Immobilien", supplierUstId: "", supplierContactId: null, invoiceNumber: "R1", documentDate: "2027-01-04", dueDate: null },
        ...{ category: "werbung", payment: "privat", note: "", privateShare: 20, reverseCharge: null, vorsteuerAnteil: 0 },
        amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
      } as never),
    );
    await belege.bookDocument(actor, d!.id as string);
    const bekannt = (await vorschlag()).filter((z) => z.herkunft === "dauerbeleg");
    expect(kurz(bekannt)).toEqual([`raum dauerbeleg Büromiete ${11 * 82_050}`, "werbeReise dauerbeleg Büromiete 9520"]);
  }, 60_000);

  const hafenbeleg = (extra = {}) =>
    mitKontierung({
      ...{ supplierName: "Hafen Immobilien", supplierUstId: "", supplierContactId: null, invoiceNumber: "R1", documentDate: "2027-01-04", dueDate: null },
      ...{ category: "miete", payment: "privat", note: "", privateShare: 0, reverseCharge: null },
      amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100 }],
      ...extra,
    } as never);

  /** Der Januarbeleg der Büromiete, noch nicht gebucht, mit anderem Betrag als in der Vorlage */
  async function januarbeleg(firma: Parameters<typeof reset>[0], angaben: Parameters<typeof hafenbeleg>[0] = {}) {
    await reset(firma);
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    await belege.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await belege.updateDocument(actor, d!.id as string, hafenbeleg(angaben));
    return d!.id as string;
  }
  const januar = async () => (await dauerzeile())!.betraege[0];
  /** Alte Belege halten nur fest, ob es einen Abzug gab, nicht den Anteil */
  const alsAlterBeleg = (id: string) =>
    ohneTrigger(sql, async (tx) => {
      await tx`update documents set vorsteuer_anteil = null where id = ${id}`;
      await tx`update document_amounts set vorsteuer_anteil = null where document_id = ${id}`;
      await tx`update document_splits set vorsteuer_anteil = null where document_id = ${id}`;
    });

  it("noch nicht gebucht: Die nicht abziehbare Steuer zählt mit, beim Kleinunternehmer ganz, sonst nach dem Anteil am Beleg oder am Satz", async () => {
    await januarbeleg({ kleinunternehmer: true });
    expect(await januar()).toBe(107_100);
    await januarbeleg({}, { vorsteuerAnteil: 5_000 });
    expect(await januar()).toBe(98_550);
    await januarbeleg({}, { amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, vorsteuerAnteil: 0 }] });
    expect(await januar()).toBe(107_100);
  }, 60_000);

  it("gebucht: Der Abzug bleibt wie beim Buchen, auch wenn die Firma ihn danach verliert", async () => {
    const id = await januarbeleg({});
    await belege.bookDocument(actor, id);
    await sql`update company set ohne_vorsteuerabzug = true`;
    expect((await dauerzeile())!.betraege.slice(0, 2)).toEqual([90_000, 97_640]);
    await alsAlterBeleg(id);
    expect(await januar()).toBe(90_000);
  }, 60_000);

  it("gebucht ohne Abzug: Auch ein alter Beleg bleibt brutto, wenn die Firma heute abzieht", async () => {
    const id = await januarbeleg({});
    await sql`update company set ohne_vorsteuerabzug = true`;
    await belege.bookDocument(actor, id);
    await sql`update company set ohne_vorsteuerabzug = false`;
    await alsAlterBeleg(id);
    expect((await dauerzeile())!.betraege.slice(0, 2)).toEqual([107_100, 82_050]);
  }, 60_000);

  it("gebucht, mehrere Betriebe (#484): Jede Position zählt mit dem Abzug ihres Betriebs", async () => {
    await januarbeleg({});
    await sql`update company set mehrere_betriebe = true`;
    const kost = async (name: string, rueckfall: boolean, ohneAbzug: boolean) => {
      const [b] = await sql`insert into betriebe (name, einkunftsart, is_fallback, ohne_vorsteuerabzug, created_by)
        values (${name}, 'selbstaendig', ${rueckfall}, ${ohneAbzug}, 'test') returning id`;
      const [k] =
        await sql`insert into cost_centers (dimension, code, name, betrieb_id, created_by) values ('kost1', ${name}, ${name}, ${b!.id}, 'test') returning id`;
      return k!.id as string;
    };
    const [solar, lehre] = [await kost("SOLAR", true, false), await kost("LEHRE", false, true)];
    const [d] = await sql`select id from documents where status = 'neu'`;
    const positions = [
      { category: "miete", taxRate: 1900, net: 60_000, ownAccountId: null, kost1Id: solar, kost2Id: null, parentId: null },
      { category: "miete", taxRate: 1900, net: 30_000, ownAccountId: null, kost1Id: lehre, kost2Id: null, parentId: null },
    ];
    await belege.updateDocument(actor, d!.id as string, { ...hafenbeleg(), positions } as never);
    await belege.bookDocument(actor, d!.id as string);
    expect(await januar()).toBe(60_000 + 35_700);
  }, 60_000);

  it("ohne Kategorie oder mit Privatanteil in Prozent (alte Belege): Es gilt der Betrag der Vorlage", async () => {
    await januarbeleg({}, { category: null });
    expect(await januar()).toBe(82_050);
    const id = await januarbeleg({});
    expect(await januar()).toBe(90_000);
    await altbestandSchreiben(sql, (tx) => tx`update documents set private_share = 20 where id = ${id}`);
    expect(await januar()).toBe(82_050);
  }, 60_000);

  it("stornierter Beleg, zu neuem Preis neu erfasst: Es zählt nicht der Betrag des stornierten", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falscher Preis", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    await belege.updateDocument(actor, neu, hafenbeleg());
    await belege.bookDocument(actor, neu);
    const teurer = { nextDate: "2027-02-04", amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] };
    await belege.updateDauerbeleg(actor, id, eingabe(teurer as Partial<DauerbelegInput>), null);
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map(() => 90_000));
  }, 60_000);

  it("Beleg in Fremdwährung ohne Kurs: Bis dahin gilt der Betrag der Vorlage", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    await belege.runDueDauerbelege(uhr.heute);
    const [d] = await sql`select id from documents where status = 'neu'`;
    await belege.updateDocument(
      actor,
      d!.id as string,
      hafenbeleg({ currency: "USD", exchangeRate: null, amounts: [{ taxRate: 1900, net: 0, tax: 0, originalNet: 90_000, originalTax: 17_100 }] }),
    );
    expect((await dauerzeile())!.betraege[0]).toBe(82_050);
  }, 60_000);

  for (const klein of [true, false])
    it(`§ 13b zählt in der EÜR wie in der BWA (${klein ? "Kleinunternehmer" : "mit Vorsteuerabzug"})`, async () => {
      await reset({ kleinunternehmer: klein });
      await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
      await vertrag({ nextDate: "2027-01-04" });
      await belege.runDueDauerbelege(uhr.heute);
      const [d] = await sql`select id from documents where status = 'neu'`;
      await belege.updateDocument(
        actor,
        d!.id as string,
        hafenbeleg({ reverseCharge: "drittland", supplierName: "Example Inc.", amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }] }),
      );
      await belege.bookDocument(actor, d!.id as string);
      const { zeilen } = await auswertungen.bwaBericht(bwaZeitraum("monat", 2027, 1, WIRTSCHAFTSJAHR_KALENDERJAHR), "keiner");
      expect((await dauerzeile())!.betraege[0]).toBe(zeilen.find((z) => z.key === "raum")!.betrag);
    }, 60_000);

  const teurerAb = async (id: string, nextDate: string) =>
    belege.updateDauerbeleg(
      actor,
      id,
      eingabe({ nextDate, amounts: [{ taxRate: 1900, net: 90_000, tax: 17_100, category: "miete" }] } as Partial<DauerbelegInput>),
      null,
    );

  it("stornierter Beleg, zum alten Preis neu erfasst, neuer Preis erst danach: Es zählt der neu erfasste", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falsche Nummer", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    await belege.bookDocument(actor, neu);
    await teurerAb(id, "2027-02-04");
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i < 1 ? 82_050 : 90_000)));
  }, 60_000);

  it("Altfall: Neuerfassung ohne Vorlage zählt mit ihrem eigenen Betrag und Datum, nicht mit dem der Vorlage (#4525)", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    const { id } = await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falsche Nummer", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    // Eine Neuerfassung aus der Zeit vor dem Fix trägt kein Paar; geändert wird nur vor dem Buchen (danach sperrt die GoBD)
    await sql`update documents set recurring_document_id = null, recurring_period = null where id = ${neu}`;
    await belege.bookDocument(actor, neu);
    await teurerAb(id, "2027-02-04");
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i < 1 ? 82_050 : 90_000)));
  }, 60_000);

  it("Neuerfassung mit geändertem Belegdatum zählt in dessen Monat, nicht im Monat des stornierten (#4525)", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox", "werbung");
    await vertrag({ nextDate: "2027-01-04" });
    await laufUndBuchen();
    const [d] = await sql`select id from documents where recurring_document_id is not null`;
    const c = await import("../belege/cancellation.ts");
    await c.cancelDocument(actor, d!.id as string, { reason: "falsche Nummer", allocationIds: [] } as never, "2027-01-20");
    const neu = await c.reenterDocument(actor, d!.id as string);
    await sql`update documents set document_date = '2027-03-15' where id = ${neu}`;
    await belege.bookDocument(actor, neu);
    // März zählt zweimal: die verschobene Neuerfassung und der reguläre Termin, den die Vorlage im März anlegt (wie bei
    // einem von Hand verschobenen Beleg, #1611); im Januar bleibt dafür keine Zeile
    expect((await dauerzeile())!.betraege).toEqual(MONATE.map((_, i) => (i === 0 ? 0 : i === 2 ? 2 * 82_050 : 82_050)));
  }, 60_000);
});
