import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import {
  actor,
  bank,
  beleg,
  kurz,
  lieferant,
  MONATE,
  planUmgebung,
  reset,
  sql,
  summe,
  umsatz,
  vertrag,
  vorschlag,
  wartung,
  zaehlt,
} from "./test-plan-quellen.ts";

const uhr = vi.hoisted(() => ({ heute: "2027-01-20" }));
vi.mock("../../today.ts", () => ({ today: () => uhr.heute }));

/* Ohne Beleg direkt auf eine Kategorie gebuchte Umsätze gehören zum Vertrag desselben Geschäftspartners (#1611). Alle Daten sind erfunden. */
describe.skipIf(!testDatabaseUrl)("Direktbuchungen im Plan (Postgres, #1611)", () => {
  planUmgebung(uhr);

  /** „Direkt buchen“ auf eine Kategorie, ohne Beleg; Ausgaben gibt es dort nur brutto, ohne Vorsteuer */
  async function direkt(datum: string, brutto: number, gegenpartei: string, kategorie: "miete" | "werbung" | "erloese" = "miete", iban: string | null = null) {
    const transactionId = await umsatz(datum, brutto, gegenpartei, iban);
    await bank.allocate(actor, { kind: "kategorie", transactionId, amount: brutto, kategorie: { kategorie, steuersatz: brutto < 0 ? 0 : 1900 } } as never);
    const [z] = await sql`select id from allocations where transaction_id = ${transactionId}`;
    return z!.id as string;
  }

  for (const [kontenrahmen, rechtsform] of [
    ["SKR03", "einzelunternehmen"],
    ["SKR04", "gmbh"],
  ] as const)
    it(`direkt vom Bankkonto gebucht, danach ein Dauerbeleg: der Vertrag zählt einmal (${rechtsform}, ${kontenrahmen})`, async () => {
      await reset({ rechtsform, kontenrahmen });
      for (const monat of MONATE) await direkt(`2026-${monat}-03`, -82_050, "HAFEN IMMOBILIEN");
      for (const monat of MONATE) await direkt(`2026-${monat}-20`, -10_000, "Lagerbox");
      await vertrag({ nextDate: "2027-01-03" });
      expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum vorjahr 120000", "raum dauerbeleg Büromiete 984600"]);
    }, 60_000);

  it.each(["bevorzugt", "weitere (#915)"])(
    "direkt gebucht unter anderem Namen: Die IBAN des Kontakts zeigt den Lieferanten, %s",
    async (rang) => {
      await reset();
      const iban = "DE02120300000000202051";
      const bevorzugt = rang === "bevorzugt";
      const bankverbindungen = [{ iban, bevorzugt }, ...(bevorzugt ? [] : [{ iban: "DE75512108001245126199", bevorzugt: true }])];
      const kontakt = await lieferant("Hafen Immobilien", bankverbindungen);
      for (const monat of MONATE) await direkt(`2026-${monat}-03`, -97_640, "Hausverwaltung Nord", "miete", "DE02 1203 0000 0000 2020 51");
      await vertrag({ nextDate: "2027-01-03", supplierContactId: kontakt });
      expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
    },
    60_000,
  );

  it("IBAN bei zwei Kontakten hinterlegt: Sie zeigt keinen Lieferanten, die Zahlungen bleiben beim Vorjahr", async () => {
    await reset();
    const iban = "DE02120300000000202051";
    const kontakt = await lieferant("Hafen Immobilien", [{ iban, bevorzugt: true }]);
    await lieferant("Kaispeicher", [{ iban, bevorzugt: true }]);
    for (const monat of MONATE) await direkt(`2026-${monat}-03`, -82_000, "Hausverwaltung Nord", "miete", iban);
    await vertrag({ nextDate: "2027-01-03", supplierContactId: kontakt });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual([`raum vorjahr ${12 * 82_000}`, "raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("nur eine Zahlung nennt die IBAN des Kontakts: Die übrigen unter demselben Namen gehören auch zu ihm", async () => {
    await reset();
    const iban = "DE02120300000000202051";
    const kontakt = await lieferant("Hafen Immobilien", [{ iban, bevorzugt: true }]);
    for (const monat of MONATE) await direkt(`2026-${monat}-03`, -82_000, "Hausverwaltung Nord", "miete", monat === "12" ? iban : null);
    await vertrag({ nextDate: "2027-01-03", supplierContactId: kontakt });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("Dauerbeleg ohne Kontakt: Die USt-ID verbindet ihn mit dem Kontakt der Zahlungen", async () => {
    await reset();
    const iban = "DE02120300000000202051";
    const kontakt = await lieferant("Kaispeicher", [{ iban, bevorzugt: true }]);
    await sql`update contacts set ust_id = 'DE136695976' where id = ${kontakt}`;
    for (const monat of MONATE) await direkt(`2026-${monat}-03`, -82_000, "Hausverwaltung Nord", "miete", iban);
    await vertrag({ nextDate: "2027-01-03", supplierUstId: "DE136695976" });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("ein Bankumsatz in zwei Teilen gebucht: Er ist eine Zahlung und belegt einen Termin", async () => {
    await reset();
    for (const monat of MONATE) {
      const transactionId = await umsatz(`2026-${monat}-03`, -82_050, "Hafen Immobilien");
      const teil = (amount: number) => ({ kind: "kategorie", amount, kategorie: { kategorie: "miete", steuersatz: 0 } });
      await bank.allocateSplit(actor, { transactionId, parts: [teil(-60_000), teil(-22_050)] } as never);
    }
    await vertrag({ nextDate: "2027-01-03" });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("Bankgebühren nennen keinen Geschäftspartner: Auch eine hohe Gebühr in einem Monat bleibt beim Vorjahr", async () => {
    await reset();
    await beleg("2026-01-05", 1_000, "Lagerbox");
    await bank.allocate(actor, { kind: "gebuehren", transactionId: await umsatz("2026-12-30", -12_000), amount: -12_000 });
    const zeilen = (await vorschlag()).filter((z) => z.kostenart !== "raum");
    expect(zeilen.map((z) => [z.herkunft, z.ausgenommen, summe(z.betraege)])).toEqual([["vorjahr", null, 12_000]]);
  }, 60_000);

  it("aufgehobene Direktbuchung belegt keinen Termin, die neue zählt", async () => {
    await reset();
    for (const monat of MONATE.slice(0, 11)) await direkt(`2026-${monat}-03`, -97_640, "Hafen Immobilien");
    const falsch = await direkt("2026-12-03", -97_640, "Hafen Immobilien");
    uhr.heute = "2026-12-20";
    await bank.reverseAllocation(actor, falsch);
    uhr.heute = "2027-01-20";
    await direkt("2026-12-04", -97_640, "Hafen Immobilien");
    await vertrag({ nextDate: "2027-01-03" });
    expect(kurz(zaehlt(await vorschlag(), "raum"))).toEqual(["raum dauerbeleg Büromiete 984600"]);
  }, 60_000);

  it("Einnahmen direkt gebucht, danach eine wiederkehrende Rechnung: der Vertrag zählt einmal", async () => {
    await reset();
    for (const monat of MONATE) await direkt(`2026-${monat}-10`, 59_500, "Nordwerk", "erloese");
    await wartung({ nextDate: "2027-01-10", recurrence: "P1M", paymentTermDays: 0 });
    expect(kurz(zaehlt(await vorschlag(), "erloese"))).toEqual(["erloese wiederkehrend Wartung 600000"]);
  }, 60_000);
});
