import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { bausteine } from "./test-altfall-verrechnung.ts";
import { actor, firma, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";

// Der Rechenweg vor #3820 (an) und ohne Teil 3 (ohneTeil3), wie in abgleich-altfall-verrechnung.test.ts
const alt = vi.hoisted(() => ({ an: false, ohneTeil3: false }));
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
  return {
    ...modul,
    hatVerrechnung: (...args: Parameters<typeof modul.hatVerrechnung>) => (alt.ohneTeil3 ? Promise.resolve(false) : modul.hatVerrechnung(...args)),
  };
});

/* Rechnung 1.000,00 € zu 19 % und 100,00 € zu 7 %; die 7-%-Position kommt zurück und ist verrechnet, offen bleiben 1.190,00 €. */
describe.skipIf(!testDatabaseUrl)("Altfall #3820: gesperrte Jahre (Postgres)", () => {
  const u = umgebung();
  const b = bausteine(u);
  const positionen = [
    { netto: 100_000, satz: 1900 as const },
    { netto: 10_000, satz: 700 as const },
  ];

  async function verrechnet(jahr = 2025, abschlag = false) {
    const id = await b.rechnung(positionen, { datum: `${jahr}-01-10`, abschlag });
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, `${jahr}-02-10`), 10_700, `${jahr}-02-11`);
    return id;
  }
  async function altZahlung(id: string, betrag: number, datum: string) {
    alt.an = alt.ohneTeil3 = true;
    const zahlung = await b.zahlen(id, betrag, datum);
    alt.an = alt.ohneTeil3 = false;
    return zahlung;
  }

  it("eine später erfasste Zahlung im März ändert die Umsatzsteuer im Juni nicht", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await verrechnet();
    await altZahlung(id, 50_000, "2025-03-05");
    await b.abschliessen(2025);
    await b.zahlen(id, 30_000, "2026-06-05");
    const juni = await b.salden("2026-06-01", "2026-06-30");
    // 119,00 € am 05.03.: 19,00 € Umsatzsteuer im März (§ 13 Abs. 1 Nr. 1 Buchst. b UStG), sonst ändert sich kein Monat
    await b.zahlen(id, 11_900, "2026-03-05");
    expect.soft((await b.salden("2026-03-01", "2026-03-31")).ust19).toBe(1_900);
    expect.soft(await b.salden("2026-06-01", "2026-06-30")).toEqual(juni);
  });

  it("zwei gleichzeitige Zahlungen berichtigen den Altfall genau einmal", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await verrechnet(2026);
    await altZahlung(id, 50_000, "2026-03-05");
    const umsaetze = [await umsatz(u, 30_000, "2026-04-05"), await umsatz(u, 20_000, "2026-05-05")];
    await Promise.all(
      umsaetze.map((transactionId, i) => u.bank.allocate(actor, { kind: "invoice", transactionId, invoiceId: id, amount: [30_000, 20_000][i]! })),
    );
    // 1.000,00 € vereinnahmt, nur zu 19 %: 1.000,00 / 1,19 × 0,19 = 159,66 €
    expect(await b.salden()).toMatchObject({ ust19: 15_966, ust7: 0, nichtFaellig19: 3_034, nichtFaellig7: 0 });
    const { verrechneteSteuerumbuchungen } = await import("./abgleich-steuerumbuchung.ts");
    const { db } = await import("../../db/index.ts");
    expect(await verrechneteSteuerumbuchungen(2026, db)).toEqual([]);
  });

  it("ohne eigene Umbuchung an einem offenen Tag bucht die Änderung die Berichtigung heute, genau einmal", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await verrechnet();
    await altZahlung(id, 50_000, "2025-03-05");
    await b.abschliessen(2025);
    // Bei Ist ändert eine Korrektur die fällige Steuer nicht (§ 13 Abs. 1 Nr. 1 Buchst. b UStG)
    const korrektur = await b.korrigieren(id, 1900, 10_000, "2026-02-10");
    const { today } = await import("../../today.ts");
    // 500,00 € zu 19 %: 79,83 €, gebucht waren 73,24 € und 2,70 € zu 7 %
    const berichtigung = { ust19: 7_983 - 7_324, ust7: -270 };
    expect(await b.salden(today(), today())).toMatchObject(berichtigung);
    await b.verrechnen(id, korrektur, 11_900, "2026-02-11");
    expect(await b.salden("2026-01-01")).toMatchObject(berichtigung);
  });

  it("GmbH: eine Korrektur mit Datum im abgeschlossenen Jahr bleibt gesperrt", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" });
    const id = await verrechnet();
    await b.abschliessen(2025);
    await expect(b.korrigieren(id, 1900, 5_000, "2025-12-10")).rejects.toThrow("abgeschlossen");
  });

  it("nach dem Abschluss auch des Jahres der Berichtigung bucht die nächste Änderung nur sich selbst", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const id = await verrechnet(2024);
    await altZahlung(id, 50_000, "2024-03-05");
    await b.abschliessen(2024);
    await b.zahlen(id, 30_000, "2025-06-05");
    await b.abschliessen(2025);
    await b.zahlen(id, 11_900, "2026-03-05");
    expect(await b.salden("2026-01-01")).toMatchObject({ ust19: 1_900, ust7: 0, nichtFaellig19: -1_900, nichtFaellig7: 0 });
  });

  it("Kontenrahmen zum Jahreswechsel umgestellt: Verrechnung nach einem Skonto im Vorjahr", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll" });
    const id = await b.rechnung(positionen, { datum: "2025-10-10" });
    const korrektur = await b.korrigieren(id, 700, 10_000, "2025-11-10");
    await b.ausbuchenNur19(id, 2_380, ["2025-12-05"]);
    await u.sql`update company set kontenrahmen = 'SKR04'`;
    await b.verrechnen(id, korrektur, 10_700, "2026-01-15");
    expect(await b.salden()).toMatchObject({ ust19: 18_620, ust7: 0 });
  });
});
