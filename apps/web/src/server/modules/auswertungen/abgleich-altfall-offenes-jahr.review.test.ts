import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { bausteine } from "./test-altfall-verrechnung.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

const alt = vi.hoisted(() => ({ an: false }));
vi.mock("../rechnungen/verrechnung-steuermix.ts", async (original) => {
  const modul = await original<typeof import("../rechnungen/verrechnung-steuermix.ts")>();
  return {
    ...modul,
    mixNachVerrechnungen: (...args: Parameters<typeof modul.mixNachVerrechnungen>) =>
      alt.an && new Error().stack!.includes("advance-payments.ts") ? Promise.resolve(new Map()) : modul.mixNachVerrechnungen(...args),
  };
});
vi.mock("../rechnungen/advance-vat-gebucht.ts", async (original) => {
  const modul = await original<typeof import("../rechnungen/advance-vat-gebucht.ts")>();
  return { ...modul, hatVerrechnung: (...args: Parameters<typeof modul.hatVerrechnung>) => (alt.an ? Promise.resolve(false) : modul.hatVerrechnung(...args)) };
});

/*
 * Ist: 500,00 € mit dem alten Rechenweg vereinnahmt und damit wieder aufgehoben. In Summe stimmt die Steuer, beide Monate sind
 * falsch: 500,00 € nur zu 19 % sind 79,83 € (§ 13 Abs. 1 Nr. 1 Buchst. b UStG), gebucht 73,24 € und 2,70 € zu 7 %. Im offenen
 * Jahr nennt der Abgleich beide Monate, und die nächste Änderung berichtigt beide. Im abgeschlossenen stimmt die Jahressteuer:
 * Im offenen Jahr ist nichts nachzubuchen, und der Abgleich nennt nichts.
 */
describe.skipIf(!testDatabaseUrl)("Altfall #3820: Altfall und seine Aufhebung im selben Jahr (Postgres)", () => {
  const u = umgebung();
  const b = bausteine(u);

  async function verrechneteRechnung(jahr: number) {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await b.rechnung(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      { datum: `${jahr}-01-10` },
    );
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, `${jahr}-02-10`), 10_700, `${jahr}-02-11`);
    return id;
  }

  /** Mit dem alten Rechenweg gebucht: 500,00 € am 05.03., mit `aufgehoben` am 20.04. zurück */
  async function altZahlung(id: string, jahr: number, aufgehoben = true) {
    alt.an = true;
    const zahlung = await b.zahlen(id, 50_000, `${jahr}-03-05`);
    if (aufgehoben) await b.zahlungAufheben(zahlung, `${jahr}-04-20`);
    alt.an = false;
  }

  async function befunde(jahr: number) {
    const { verrechneteSteuerumbuchungen } = await import("./abgleich-steuerumbuchung.ts");
    const { db } = await import("../../db/index.ts");
    return (await verrechneteSteuerumbuchungen(jahr, db))
      .filter((z) => z.journal !== z.vorgang)
      .map((z) => `${z.zeitraum} ${z.journal} ${z.vorgang}`)
      .sort();
  }
  const steuerumbuchungen = async (jahr: number) => (await b.journal()).filter((z) => z.startsWith(`${jahr}`) && z.includes("Umsatzsteuer")).length;

  for (const vorjahr of [false, true])
    it(`offenes Jahr${vorjahr ? ", dazu dasselbe im abgeschlossenen Vorjahr" : ""}: beide Monate genannt und berichtigt`, { timeout: 60_000 }, async () => {
      const id = await verrechneteRechnung(vorjahr ? 2025 : 2026);
      if (vorjahr) await altZahlung(id, 2025);
      await altZahlung(id, 2026);
      if (vorjahr) await b.abschliessen(2025);
      expect(await befunde(2026)).toEqual(["2026-03 270 0", "2026-03 7324 7983", "2026-04 -270 0", "2026-04 -7324 -7983"]);
      await b.zahlen(id, 11_900, "2026-06-05");
      expect(await b.salden("2026-03-01", "2026-03-31")).toMatchObject({ ust19: 7_983, ust7: 0 });
      expect(await b.salden("2026-04-01", "2026-04-30")).toMatchObject({ ust19: -7_983, ust7: 0 });
      expect(await b.salden("2026-06-01", "2026-06-30")).toMatchObject({ ust19: 1_900, ust7: 0 });
      expect(await befunde(2026)).toEqual([]);
    });

  it("abgeschlossenes Jahr: bucht im offenen nichts nach", { timeout: 60_000 }, async () => {
    const id = await verrechneteRechnung(2025);
    await altZahlung(id, 2025);
    await b.abschliessen(2025);
    await b.zahlen(id, 11_900, "2026-06-05");
    expect(await steuerumbuchungen(2026)).toBe(2);
    expect(await b.salden("2026-01-01")).toMatchObject({ ust19: 1_900, ust7: 0 });
    expect([...(await befunde(2025)), ...(await befunde(2026))]).toEqual([]);
  });

  it("die Nachbuchung liegt inzwischen selbst in einem abgeschlossenen Jahr: genannt bleibt nur das Jahr der Zahlung", { timeout: 60_000 }, async () => {
    const id = await verrechneteRechnung(2024);
    await altZahlung(id, 2024, false);
    await b.abschliessen(2024);
    await b.zahlen(id, 11_900, "2025-01-05");
    // 19,00 € auf die neue Zahlung, dazu 79,83 € − 73,24 € = 6,59 € aus 2024
    expect(await b.salden("2025-01-01", "2025-01-31")).toMatchObject({ ust19: 2_559, ust7: -270 });
    await b.abschliessen(2025);
    await b.zahlen(id, 11_900, "2026-06-05");
    expect(await steuerumbuchungen(2026)).toBe(2);
    expect(await b.salden("2026-01-01")).toMatchObject({ ust19: 1_900, ust7: 0 });
    expect(await befunde(2024)).toEqual(["2024-03 270 0", "2024-03 7324 7983"]);
    expect([...(await befunde(2025)), ...(await befunde(2026))]).toEqual([]);
  });

  for (const rechtsform of ["einzelunternehmen", "gmbh"] as const)
    it(`Soll, Vorkasse vor der Leistung (${rechtsform}): genannt, Aufheben und neu Erfassen berichtigt`, { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform });
      const id = await b.rechnung(
        [
          { netto: 100_000, satz: 1900 },
          { netto: 10_000, satz: 700 },
        ],
        { datum: "2026-01-10", leistung: "2026-04-20" },
      );
      await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, "2026-02-10"), 10_700, "2026-02-11");
      alt.an = true;
      const zahlung = await b.zahlen(id, 119_000, "2026-03-05");
      alt.an = false;
      // 1.000,00 € vor der Leistung vereinnahmt: 190,00 € im März (§ 13 Abs. 1 Nr. 1 Buchst. a Satz 4 UStG)
      expect.soft(await befunde(2026)).toEqual(["2026-03 17433 19000", "2026-03 642 0", "2026-04 -642 0", "2026-04 1567 0"]);
      await b.zahlungAufheben(zahlung, "2026-03-06");
      expect.soft(await b.salden("2026-03-01", "2026-03-31"), "März ohne Zahlung").toMatchObject({ ust19: 0, ust7: 0 });
      expect.soft(await b.salden("2026-04-01", "2026-04-30"), "April ohne Zahlung").toMatchObject({ ust19: 19_000, ust7: 0 });
      await b.zahlen(id, 119_000, "2026-03-07");
      expect.soft(await b.salden("2026-03-01", "2026-03-31"), "März").toMatchObject({ ust19: 19_000, ust7: 0 });
      expect.soft(await b.salden("2026-04-01", "2026-04-30"), "April").toMatchObject({ ust19: 0, ust7: 0 });
      expect.soft(await befunde(2026)).toEqual([]);
    });

  it("Soll, Schlussrechnung nach voller Anzahlung, beides alt gebucht: genannt, Aufheben berichtigt", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await b.rechnung(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      { datum: "2026-01-10", abschlag: true },
    );
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, "2026-02-10"), 10_700, "2026-02-11");
    alt.an = true;
    const zahlung = await b.zahlen(id, 119_000, "2026-03-05");
    const entwurf = await u.invoices.createDraft(actor, {
      contactId: u.contactId,
      issueDate: "2026-04-20",
      serviceFrom: "2026-04-20",
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      variant: "schluss",
      deducts: [id],
      lines: [{ description: "Gesamtleistung", quantity: 1000, unit: "Psch.", unitPrice: 300_000, taxRate: 1900 }],
    });
    await u.invoices.finalizeInvoice(actor, entwurf.id, kleinunternehmerStand);
    alt.an = false;
    expect.soft(await befunde(2026)).toEqual(["2026-03 17433 19000", "2026-03 642 0", "2026-04 -642 0", "2026-04 1567 0"]);
    await b.zahlungAufheben(zahlung, "2026-03-06");
    expect.soft(await b.salden("2026-03-01", "2026-03-31")).toMatchObject({ ust19: 0, ust7: 0 });
    expect.soft(await befunde(2026)).toEqual([]);
  });

  it("Soll, zweite Korrektur am Leistungstag verrechnet: berichtigt die alte Vorkasse mit", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await b.rechnung(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      { datum: "2026-01-10", leistung: "2026-04-20" },
    );
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, "2026-02-10"), 10_700, "2026-02-11");
    const zweite = await b.korrigieren(id, 1900, 10_000, "2026-02-20");
    alt.an = true;
    await b.zahlen(id, 107_100, "2026-03-05");
    alt.an = false;
    await b.verrechnen(id, zweite, 11_900, "2026-04-20");
    // 900,00 € vor der Leistung vereinnahmt: 171,00 € im März
    expect.soft(await b.salden("2026-03-01", "2026-03-31")).toMatchObject({ ust19: 17_100, ust7: 0 });
    expect.soft(await b.salden("2026-04-01", "2026-04-30")).toMatchObject({ ust19: 0, ust7: 0 });
    expect.soft(await befunde(2026)).toEqual([]);
  });
});
