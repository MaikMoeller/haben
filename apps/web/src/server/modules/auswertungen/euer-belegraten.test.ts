import type { DocumentInput } from "../belege/beleg-schema.ts";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, umsatz } from "./test-korrektur-ausbuchung.ts";

/*
 * Ein in Raten bezahlter Beleg ergibt zusammen genau die gebuchten Beträge, auch über den Jahreswechsel und nach einer
 * aufgehobenen Zahlung (#3437). Jede Rate zählt, was mit ihr insgesamt bezahlt ist, abzüglich des schon Erfassten.
 */

type Position = { category: string; taxRate: number; net: number; kost1Id?: string };

const faelle = (["SKR03", "SKR04"] as const).flatMap((kontenrahmen) => (["ist", "soll"] as const).map((versteuerung) => ({ kontenrahmen, versteuerung })));

describe.skipIf(!testDatabaseUrl)("EÜR: Belege in Raten (Postgres, #3437)", () => {
  const u = umgebung();

  async function beleg(positionen: Position[], angaben: Partial<DocumentInput> = {}) {
    const documents = await import("../belege/index.ts");
    u.zaehler += 1;
    const { id } = await documents.uploadDocument(actor, {
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x72, u.zaehler % 256, Math.floor(u.zaehler / 256)]),
      filename: `raten-${u.zaehler}.jpg`,
    });
    const saetze = [...new Set(positionen.map((p) => p.taxRate))];
    await documents.updateDocument(actor, id, {
      supplierName: "Bürohaus Beispiel GmbH",
      supplierUstId: "",
      invoiceNumber: `R-${u.zaehler}`,
      documentDate: "2025-11-03",
      dueDate: null,
      payment: "bank",
      note: "",
      amounts: saetze.map((taxRate) => {
        const net = positionen.filter((p) => p.taxRate === taxRate).reduce((s, p) => s + p.net, 0);
        return { taxRate, net, tax: angaben.reverseCharge ? 0 : Math.round((net * taxRate) / 10_000) };
      }),
      positions: positionen,
      ...angaben,
    } as DocumentInput);
    await documents.bookDocument(actor, id);
    return id;
  }

  /** Bezahlt `betrag` über das Geschäftskonto und gibt die Zuordnung zurück */
  async function zahle(documentId: string, betrag: number, datum: string): Promise<string> {
    const transactionId = await umsatz(u, -betrag, datum);
    await u.bank.allocate(actor, { kind: "document", transactionId, documentId, amount: -betrag });
    const [zuordnung] = await u.sql`select id from allocations where transaction_id = ${transactionId}`;
    return zuordnung!.id as string;
  }

  /** Zeilen der EÜR mit Betrag; die Gegenprobe nach der DATEV-Formel muss dabei aufgehen */
  async function euer(jahr: number): Promise<Record<string, number>> {
    const { abweichungen, euerAbgleich } = await import("./abgleich.ts");
    expect(abweichungen((await euerAbgleich(jahr)).zeilen)).toEqual([]);
    const e = await u.reports.euerForYear(jahr);
    return Object.fromEntries(
      [...[...e.einnahmen, ...e.ausgaben].map((z) => [z.key, z.amount] as const), ["bewirtungNichtAbziehbar", e.bewirtungNichtAbziehbar] as const].filter(
        ([, betrag]) => betrag !== 0,
      ),
    );
  }

  const software = { category: "software", taxRate: 0, net: 10_000 };
  const geldverkehr = { category: "geldverkehr", taxRate: 0, net: 10_000 };
  const summe = (jahre: Record<string, number>[], key: string) => jahre.reduce((s, jahr) => s + (jahr[key] ?? 0), 0);

  describe.each(faelle)("$kontenrahmen, $versteuerung", (fall) => {
    // Einzeln gerundet wären es 25,00 € und 25,01 € und dann 74,99 € und 75,00 €, also 99,99 € und 100,01 €
    it("zwei Raten im selben Jahr", async () => {
      await firma(u, fall);
      const id = await beleg([software, geldverkehr]);
      await zahle(id, 5_001, "2026-01-10");
      await zahle(id, 14_999, "2026-02-10");
      expect(await euer(2026)).toEqual({ "ausgabe:software": 10_000, "ausgabe:geldverkehr": 10_000 });
    }, 60_000);

    it("zwei Raten über den Jahreswechsel; die zweite ändert das erste Jahr nicht", async () => {
      await firma(u, fall);
      const id = await beleg([software, geldverkehr]);
      await zahle(id, 5_001, "2025-12-10");
      const vorher = await euer(2025);
      expect(Object.values(vorher).sort()).toEqual([2_500, 2_501]);
      await zahle(id, 14_999, "2026-02-10");
      const jahre = [await euer(2025), await euer(2026)];
      expect(jahre[0]).toEqual(vorher);
      expect([summe(jahre, "ausgabe:software"), summe(jahre, "ausgabe:geldverkehr")]).toEqual([10_000, 10_000]);
      expect(jahre[1]!["ausgabe:software"]! + jahre[1]!["ausgabe:geldverkehr"]!).toBe(14_999);
    }, 60_000);

    it("aufgehobene Rate: Sie nimmt genau ihre Beträge zurück, die nächste gleicht aus", async () => {
      await firma(u, fall);
      const id = await beleg([software, geldverkehr]);
      const erste = await zahle(id, 5_001, "2025-12-10");
      await zahle(id, 14_999, "2026-01-10");
      const [y25, voll] = [await euer(2025), await euer(2026)];
      await u.bank.reverseAllocation(actor, erste, "2026-02-01");
      const aufgehoben = await euer(2026);
      for (const key of ["ausgabe:software", "ausgabe:geldverkehr"]) expect(aufgehoben[key]).toBe(voll[key]! - y25[key]!);
      await zahle(id, 5_001, "2026-03-01");
      const jahre = [await euer(2025), await euer(2026)];
      expect(jahre[0]).toEqual(y25);
      expect([summe(jahre, "ausgabe:software"), summe(jahre, "ausgabe:geldverkehr")]).toEqual([10_000, 10_000]);
    }, 60_000);

    // 238,00 €: Je Rate gerundet ergäben drei Raten zu 79,33 €, 79,33 € und 79,34 € 38,01 € Vorsteuer
    it("Vorsteuer und Bewirtung in drei Raten wie in einer Zahlung", async () => {
      await firma(u, fall);
      const positionen = [
        { category: "bewirtung", taxRate: 1900, net: 1_005 },
        { category: "software", taxRate: 1900, net: 18_995 },
      ];
      const [ganz, raten] = [await beleg(positionen, { documentDate: "2026-01-02" }), await beleg(positionen, { documentDate: "2027-01-02" })];
      await zahle(ganz, 23_800, "2026-01-10");
      for (const [i, betrag] of [7_933, 7_933, 7_934].entries()) await zahle(raten, betrag, `2027-0${i + 1}-10`);
      // 70 % von 10,05 € sind 7,035 €
      expect(await euer(2026)).toEqual({ "ausgabe:software": 18_995, "ausgabe:bewirtung": 704, bewirtungNichtAbziehbar: 301, vorsteuer: 3_800 });
      expect(await euer(2027)).toEqual(await euer(2026));
    }, 60_000);

    it("ohne Vorsteuerabzug", async () => {
      await firma(u, fall);
      const id = await beleg(
        [
          { category: "software", taxRate: 1900, net: 10_000 },
          { category: "geldverkehr", taxRate: 1900, net: 10_000 },
        ],
        { vorsteuerAnteil: 0 },
      );
      for (const [i, betrag] of [7_933, 7_933, 7_934].entries()) await zahle(id, betrag, `2026-0${i + 1}-10`);
      expect(await euer(2026)).toEqual({ "ausgabe:software": 11_900, "ausgabe:geldverkehr": 11_900 });
    }, 60_000);

    it("Anlage in Raten mit aufgehobener Rate: Die Gegenprobe nach der DATEV-Formel geht auf", async () => {
      await firma(u, fall);
      const asset = { name: "Server", kind: "edv" as const, method: "linear" as const, usefulLifeMonths: 36 };
      const id = await beleg([{ category: "anlage", taxRate: 1900, net: 100_000 }], { asset } as Partial<DocumentInput>);
      const { bookDepreciation } = await import("../buchhaltung/assets.ts");
      for (const jahr of [2025, 2026]) await bookDepreciation(actor, jahr, `${jahr}-12-31`);
      const erste = await zahle(id, 39_667, "2026-01-10");
      await zahle(id, 39_667, "2026-02-10");
      expect((await euer(2026)).vorsteuer).toBe(12_667);
      await u.bank.reverseAllocation(actor, erste, "2026-03-01");
      expect((await euer(2026)).vorsteuer).toBe(6_334);
      await zahle(id, 79_333, "2026-04-10");
      expect((await euer(2026)).vorsteuer).toBe(19_000);
    }, 60_000);

    // Die Steuer nach § 13b ist mit 19,00 € höher als jede Position. Ein Rest von 0,02 € stünde sonst unter den Einnahmen
    it("§ 13b: Rundungsrest einer Teilzahlung im Aufwand, nicht in der Umsatzsteuer", async () => {
      await firma(u, fall);
      const kategorien = ["software", "geldverkehr", "werbung", "edv", "buero", "porto", "telefon", "fortbildung", "beratung", "sonstiges"];
      const id = await beleg(
        kategorien.map((category) => ({ category, taxRate: 1900, net: 1_000 })),
        { reverseCharge: "eu" },
      );
      await zahle(id, 5_002, "2026-01-10");
      const teil = await euer(2026);
      expect(teil.vereinnahmteUst).toBeUndefined();
      expect(Object.values(teil).sort()).toEqual([...kategorien.slice(1).map(() => 500), 502]);
      await zahle(id, 4_998, "2026-02-10");
      expect(await euer(2026)).toEqual(Object.fromEntries(kategorien.map((k) => [`ausgabe:${k}`, 1_000])));
    }, 60_000);

    it("Kostenstellen: je KOST1 zusammen der gebuchte Betrag", async () => {
      await firma(u, fall);
      const { createCostCenter } = await import("../kostenstellen/index.ts");
      const kostenstelle = async (code: string) => {
        const [vorhanden] = await u.sql<{ id: string }[]>`select id from cost_centers where dimension = 'kost1' and code = ${code}`;
        return vorhanden?.id ?? createCostCenter(actor, { dimension: "kost1", code, name: code });
      };
      const id = await beleg([
        { ...software, kost1Id: await kostenstelle("A") },
        { ...geldverkehr, kost1Id: await kostenstelle("B") },
      ]);
      await zahle(id, 5_001, "2026-01-10");
      await zahle(id, 14_999, "2026-02-10");
      const { gruppen } = await u.reports.kostenstellenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1, modus: "euer" });
      expect(Object.fromEntries(gruppen.filter((g) => g.betrag !== 0).map((g) => [g.kost1, g.betrag]))).toEqual({ A: 10_000, B: 10_000 });
    }, 60_000);
  });
});
