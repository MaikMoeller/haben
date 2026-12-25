import { describe, expect, it, vi } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { bausteine } from "./test-altfall-verrechnung.ts";
import { firma, umgebung } from "./test-korrektur-ausbuchung.ts";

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
 * Der Abgleich nennt den Altfall, bis die nächste Änderung ihn berichtigt, im abgeschlossenen Jahr auch danach. Die
 * Berichtigung selbst darf keinen neuen Befund der Umsatzsteuer-Verprobung auslösen: Er bliebe für immer stehen
 * (docs/buchhaltung.md, „Abgleich im Journal“: ein Cent je Satz und Buchung gilt als Rundung). Rechnung 1.000,00 € zu 19 %, 100,00 € zu 7 % (verrechnet).
 */
describe.skipIf(!testDatabaseUrl)("Altfall #3820: Berichtigung und Umsatzsteuer-Verprobung (Postgres)", () => {
  const u = umgebung();
  const b = bausteine(u);

  const verprobung = async (jahr: number) => {
    const { abgleichJahr, abweichungen } = await import("./abgleich.ts");
    const { zeilen } = await abgleichJahr(jahr, "2026-12-23", undefined, new Map());
    return abweichungen(zeilen)
      .filter((z) => z.bereich === "ustva")
      .map((z) => `${z.zeitraum} ${z.posten}: ${z.journal} statt ${z.quelle}`);
  };

  for (const { raten, betrag, jahr } of [
    { raten: 1, betrag: 119_000, jahr: 2026 },
    { raten: 1, betrag: 1_043, jahr: 2026 },
    { raten: 4, betrag: 1_386, jahr: 2025 },
    { raten: 6, betrag: 15_000, jahr: 2025 },
  ])
    it(`${raten} alte Zahlung(en) über ${betrag / 100} € aus ${jahr}`, { timeout: 60_000 }, async () => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
      const id = await b.rechnung(
        [
          { netto: 100_000, satz: 1900 },
          { netto: 10_000, satz: 700 },
        ],
        { datum: `${jahr}-01-10` },
      );
      await b.verrechnen(id, await b.korrigieren(id, 700, 10_000, `${jahr}-02-10`), 10_700, `${jahr}-02-11`);
      alt.an = true;
      const zahlungen: string[] = [];
      for (let i = 0; i < raten; i++) zahlungen.push(await b.zahlen(id, betrag, `${jahr}-0${3 + i}-05`));
      alt.an = false;
      expect(await verprobung(jahr), "vor der Berichtigung").toEqual([]);
      if (jahr === 2025) await b.abschliessen(2025);
      if (raten * betrag < 119_000) await b.zahlen(id, 10_000, "2026-11-05");
      else await b.zahlungAufheben(zahlungen[0]!, "2026-11-05");
      expect(await verprobung(2026), "nach der Berichtigung").toEqual([]);
    });
});
