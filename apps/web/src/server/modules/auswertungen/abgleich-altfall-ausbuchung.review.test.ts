import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { bausteine } from "./test-altfall-verrechnung.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";

// Rechenweg auf main: Plan ohne Mix nach Verrechnungen, Stand davor aus dem Plan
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
 * Rechnung 1.000,00 € zu 19 % und 100,00 € zu 7 %, die 7-%-Position kommt per Korrektur zurück. Auf den Rest geht ein Skonto
 * oder Ausfall, bevor die Korrektur verrechnet wird; er mindert nur das Entgelt zu 19 % (§ 17 Abs. 1 Satz 1 UStG).
 */
describe.skipIf(!testDatabaseUrl)("Altfall #3820: Verrechnung nach einer Ausbuchung bei offener Korrektur (Postgres)", () => {
  const u = umgebung();
  const b = bausteine(u);

  async function ausgebucht(rechtsform: "einzelunternehmen" | "gmbh", kind: "skonto" | "forderungsausfall", betrag: number) {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform });
    const id = await b.rechnung(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      { datum: "2025-10-10" },
    );
    const korrektur = await b.korrigieren(id, 700, 10_000, "2025-11-10");
    await b.ausbuchenNur19(id, betrag, ["2025-12-05"], kind);
    return { id, korrektur };
  }

  for (const rechtsform of ["einzelunternehmen", "gmbh"] as const) {
    it(`${rechtsform}, Rechenweg main: Verrechnung im neuen Jahr geht (Kontrolle)`, { timeout: 60_000 }, async () => {
      alt.an = true;
      try {
        const { id, korrektur } = await ausgebucht(rechtsform, "skonto", 2_380);
        await b.abschliessen(2025);
        await b.verrechnen(id, korrektur, 10_700, "2026-01-15");
      } finally {
        alt.an = false;
      }
    });

    it(`${rechtsform}, Jahr offen: 2 % Skonto mindern nur 19 %`, { timeout: 60_000 }, async () => {
      const { id, korrektur } = await ausgebucht(rechtsform, "skonto", 2_380);
      await b.verrechnen(id, korrektur, 10_700, "2026-01-15");
      // 190,00 € − 3,80 €
      expect(await b.salden()).toMatchObject({ ust19: 18_620, ust7: 0, nichtFaellig19: 0, nichtFaellig7: 0 });
    });

    for (const [kind, betrag, steuer] of [
      ["skonto", 2_380, 18_620],
      ["forderungsausfall", 119_000, 0],
    ] as const)
      it(`${rechtsform}, ${kind} 2025, Jahr abgeschlossen: Verrechnung am 15.01.2026 geht`, { timeout: 60_000 }, async () => {
        const { id, korrektur } = await ausgebucht(rechtsform, kind, betrag);
        await b.abschliessen(2025);
        await b.verrechnen(id, korrektur, 10_700, "2026-01-15");
        expect(await b.salden()).toMatchObject({ ust19: steuer, ust7: 0 });
      });
  }

  // Vor der Leistung mindert das Skonto bei Soll noch keine Umsatzsteuer; falsch steht dann nur die Abgrenzung der GmbH.
  it("gmbh, Skonto nach Verrechnung mit dem alten Mix, Jahr abgeschlossen: die nächste Zahlung berichtigt die Abgrenzung", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const id = await b.rechnung(
      [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 700 },
      ],
      { datum: "2025-10-10", abschlag: true },
    );
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, "2025-11-10"), 10_700, "2025-11-11");
    alt.an = true;
    await u.bank.writeOff(actor, { kind: "skonto", invoiceId: id, date: "2025-12-05", amount: 2_380 }).finally(() => (alt.an = false));
    await b.abschliessen(2025);
    const { ACCOUNTS } = await import("@haben/core");
    const saldo = async (konto: string) =>
      Number((await u.sql`select coalesce(sum(credit - debit), 0) as s from journal_lines where account = ${konto}`)[0]!.s);
    expect(await saldo(ACCOUNTS.SKR03.ustNichtFaellig[700])).not.toBe(0);
    await b.zahlen(id, 116_620, "2026-01-15");
    // Bezahlt ist alles bis auf das Skonto zu 19 %: nichts zu 7 %, 186,20 € fällig (§ 17 Abs. 1 UStG)
    expect(await b.salden()).toMatchObject({ ust19: 18_620, ust7: 0, nichtFaellig19: 0, nichtFaellig7: 0, anzahlungen: 98_000 });
  });
});
