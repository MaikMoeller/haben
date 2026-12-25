import { ACCOUNTS } from "@haben/core";
import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { bausteine } from "./test-altfall-verrechnung.ts";
import { actor, firma, umgebung } from "./test-korrektur-ausbuchung.ts";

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
 * Rechnung zu 19 % mit 600,00 € auf A und 400,00 € auf B, zu 7 % mit 100,00 € auf B; die 7-%-Position kommt zurück.
 * Nach voller Zahlung trägt A 114,00 €, B 76,00 € Umsatzsteuer, „nicht fällig“ ist je Kostenstelle ausgeglichen.
 */
describe.skipIf(!testDatabaseUrl)("Altfall #3820: Altfall mit Kostenstellen (Postgres)", () => {
  const u = umgebung();
  const b = bausteine(u);

  let lauf = 0;

  const jeKost = async (konten: string[]) =>
    (
      await u.sql`select l.account, l.kost1, l.kost2, sum(l.credit - l.debit)::int as s from journal_lines l where l.account in ${u.sql(konten)}
        group by 1, 2, 3 having sum(l.credit - l.debit) <> 0 order by 1, 2, 3`
    ).map((r) => `${r.account} ${r.kost1 ?? "-"} ${r.kost2 ?? "-"} ${r.s}`);

  /** Rechnung, Korrektur, Verrechnung, zwei Zahlungen; `altfall`: die erste ist noch nach dem alten Mix gebucht */
  async function ablauf(art: { rechtsform: "einzelunternehmen" | "gmbh"; versteuerung: "ist" | "soll" }, altfall: boolean, gesperrt: boolean) {
    const n = ++lauf;
    await firma(u, { kontenrahmen: "SKR03", ...art });
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const A = await createCostCenter(actor, { dimension: "kost1", code: `A${n}`, name: "A" });
    const B = await createCostCenter(actor, { dimension: "kost1", code: `B${n}`, name: "B" });
    const X = await createCostCenter(actor, { dimension: "kost2", code: `X${n}`, name: "X" });
    const id = await b.rechnung(
      [
        { netto: 60_000, satz: 1900, kost1Id: A, kost2Id: X },
        { netto: 40_000, satz: 1900, kost1Id: B },
        { netto: 10_000, satz: 700, kost1Id: B },
      ],
      { datum: "2025-10-10", leistung: "2026-04-20" },
    );
    await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, "2025-11-10"), 10_700, "2025-11-11");
    alt.an = altfall;
    await b.zahlen(id, 50_000, "2025-12-05");
    alt.an = false;
    if (gesperrt) await b.abschliessen(2025);
    await b.zahlen(id, 69_000, "2026-06-05");
    const k = ACCOUNTS.SKR03;
    const alle = await jeKost([
      k.ustNichtFaellig[1900],
      k.ustNichtFaellig[700],
      k.ust[1900],
      k.ust[700],
      k.erloese[1900],
      k.erloese[700],
      k.erhalteneAnzahlungen,
      k.forderungen,
    ]);
    return alle.map((z) => z.replaceAll(new RegExp(`([ABX])${n}\\b`, "g"), "$1"));
  }

  for (const versteuerung of ["ist", "soll"] as const)
    for (const gesperrt of [false, true])
      it(`EÜR, ${versteuerung}, Altzahlung im abgeschlossenen Jahr: ${gesperrt}`, { timeout: 60_000 }, async () => {
        expect(await ablauf({ rechtsform: "einzelunternehmen", versteuerung }, true, gesperrt)).toEqual([
          "1776 A - 11400",
          "1776 B - 7600",
          "8400 A X 60000",
          "8400 B - 40000",
        ]);
      });

  // Bei Bilanz folgt die Umsatzsteuer nach dem Festschreiben keiner KOST1 (rechnung-kost1.ts); verglichen wird mit demselben Ablauf ohne Altfall
  for (const versteuerung of ["ist", "soll"] as const) {
    const ohne: string[] = [];
    it(`GmbH, ${versteuerung}: Kontrolle ohne Altfall`, { timeout: 60_000 }, async () => {
      ohne.push(...(await ablauf({ rechtsform: "gmbh", versteuerung }, false, false)));
      expect(ohne).toEqual(expect.arrayContaining(["8400 A X 60000", "8400 B - 40000"]));
    });
    for (const gesperrt of [false, true])
      it(`GmbH, ${versteuerung}: Altfall wie ohne, Jahr abgeschlossen ${gesperrt}`, { timeout: 60_000 }, async () => {
        expect(await ablauf({ rechtsform: "gmbh", versteuerung }, true, gesperrt)).toEqual(ohne);
      });
  }

  it("GmbH, 0 % vor dem 18.12.2026 auf 8200 gebucht (#3407): die Zahlung bucht den Erlös nicht auf ein anderes Konto um", { timeout: 60_000 }, async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "soll", rechtsform: "gmbh" });
    const konten = ACCOUNTS.SKR03 as { erloeseNullsatz: string };
    konten.erloeseNullsatz = "8200";
    const id = await b
      .rechnung(
        [
          { netto: 100_000, satz: 0 },
          { netto: 10_000, satz: 1900 },
        ],
        { datum: "2026-11-20" },
      )
      .finally(() => (konten.erloeseNullsatz = "8290"));
    konten.erloeseNullsatz = "8200";
    await b.verrechnen(id, await b.korrigieren(id, 1900, 10_000, "2026-11-25"), 11_900, "2026-11-26").finally(() => (konten.erloeseNullsatz = "8290"));
    const vorher = await b.journal();
    await b.zahlen(id, 100_000, "2026-12-20");
    expect(vorher.join()).toContain("8200");
    // Ein Zahlungseingang nach der Leistung bucht nur Bank an Forderungen
    expect((await b.journal()).slice(vorher.length)).toEqual([
      expect.stringMatching(/^2026-12-20 .*(1200 S100000 H0|1400 S0 H100000)/),
      expect.stringMatching(/^2026-12-20 .*(1200 S100000 H0|1400 S0 H100000)/),
    ]);
  });
});
