import { ACCOUNTS } from "@haben/core";
import { beforeAll, describe, expect, it } from "vitest";
import { leeren, testDatabaseUrl } from "../../test-db.ts";
import { actor, firma, umgebung, type Zeile } from "./test-korrektur-ausbuchung.ts";
import { neuerSatz } from "./test-neuer-satz.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/*
 * Storno und Erstattung nach einer verrechneten Korrektur (#3862), je KOST1: Die Erstattung nimmt genau zurück, was die Zahlung
 * je Kostenstelle erfasst hat. Danach stehen EÜR und Umsatzsteuer auch je KOST1 auf null, auf den Cent.
 */
describe.skipIf(!testDatabaseUrl)("Storno und Erstattung nach einer Verrechnung, je KOST1 (Postgres, #3862)", () => {
  const u = umgebung();
  const { verrechne, zahle, einnahmen } = neuerSatz(u);
  type Position = Zeile & { kost1?: "A" | "B" };
  const kost1Id = new Map<string, string>();

  // Einmal für alle Tests: Die Umgebung leert die Kostenstellen nicht, und ihr Leeren nähme das Bankkonto mit
  beforeAll(async () => {
    await leeren(u.sql)`truncate cost_centers cascade`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    for (const code of ["A", "B"]) kost1Id.set(code, await createCostCenter(actor, { dimension: "kost1", code, name: code }));
  });

  async function beleg(positionen: Position[], issueDate: string, correctsId?: string) {
    const draft = await u.invoices.createDraft(
      actor,
      {
        contactId: u.contactId,
        issueDate,
        serviceFrom: null,
        serviceTo: null,
        paymentTermDays: 14,
        format: "zugferd",
        note: "",
        lines: positionen.map((p) => ({
          description: "Leistung",
          quantity: 1000,
          unit: "Psch.",
          unitPrice: p.netto,
          taxRate: p.satz,
          kost1Id: p.kost1 ? kost1Id.get(p.kost1)! : null,
        })),
      },
      correctsId ? { kind: "korrektur", correctsId } : {},
    );
    return u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand, { nullsatz: true });
  }

  /** Einnahmen der EÜR 2026 je KOST1, ohne Beträge von null */
  async function jeKost1() {
    const { gruppen } = await u.reports.kostenstellenBericht({ von: "2026-01-01", bis: "2026-12-31", seite: 1, modus: "euer" });
    return Object.fromEntries(gruppen.filter((g) => g.ertrag !== 0).map((g) => [g.kost1 ?? "ohne", g.ertrag]));
  }

  /** Salden der Konten „Umsatzsteuer“ und „Umsatzsteuer nicht fällig“ je KOST1, ohne null */
  async function umsatzsteuerJeKost1() {
    const { ust, ustNichtFaellig } = ACCOUNTS[u.kr];
    const konten = [ust[1900], ust[700], ustNichtFaellig[1900], ustNichtFaellig[700]];
    return u.sql`select account, kost1, sum(debit - credit)::int as saldo from journal_lines where account in ${u.sql(konten)}
      group by account, kost1 having sum(debit - credit) <> 0`;
  }

  /** Rechnung, Korrektur und Verrechnung, dann `bezahlt` gezahlt (ohne Angabe der ganze Rest); Rückgabe: Storno und Erstattung */
  async function bezahle(positionen: Position[], korrigiert: Position[], bezahlt?: number) {
    const rechnung = await beleg(positionen, "2026-09-01");
    const korrektur = await beleg(korrigiert, "2026-09-10", rechnung.id);
    const verrechnung = await verrechne(rechnung.id, korrektur.id, -korrektur.gross);
    const betrag = bezahlt ?? rechnung.gross + korrektur.gross;
    await zahle(rechnung.id, betrag, "2026-10-05");
    return async () => {
      await u.invoices.reverseInvoiceSettlement(actor, verrechnung, "2026-10-10", "Auftrag geplatzt");
      const storno = await u.invoices.cancelInvoice(actor, rechnung.id, "2026-10-10");
      await zahle(storno.id, -betrag, "2026-10-12");
    };
  }

  const A19: Position = { netto: 100_000, satz: 1900, kost1: "A" };
  const minus = (p: Position): Position => ({ ...p, netto: -p.netto });
  const FAELLE: { name: string; positionen: Position[]; korrigiert: Position[]; bezahlt: Record<string, number> }[] = [
    {
      name: "die Korrektur nimmt die Position mit KOST1 ganz weg (#877)",
      positionen: [A19, { netto: 50_000, satz: 1900 }],
      korrigiert: [minus(A19)],
      bezahlt: { ohne: 59_500 },
    },
    {
      name: "die Korrektur stellt sie auf 7 % um, die Position ohne KOST1 hat schon 7 %",
      positionen: [A19, { netto: 50_000, satz: 700 }],
      korrigiert: [minus(A19), { ...A19, satz: 700 }],
      bezahlt: { A: 107_000, ohne: 53_500 },
    },
    {
      name: "die Korrektur stellt sie auf 0 % um, die Position ohne KOST1 hat schon 0 %",
      positionen: [A19, { netto: 50_000, satz: 0 }],
      korrigiert: [minus(A19), { ...A19, satz: 0 }],
      bezahlt: { A: 100_000, ohne: 50_000 },
    },
    {
      name: "nur die Korrektur trägt eine KOST1",
      positionen: [
        { netto: 100_000, satz: 1900 },
        { netto: 10_000, satz: 1900 },
      ],
      korrigiert: [
        { netto: -10_000, satz: 1900, kost1: "B" },
        { netto: 10_000, satz: 700, kost1: "B" },
      ],
      bezahlt: { ohne: 130_900, B: -1_200 },
    },
  ];

  it.each(FAELLE.flatMap((fall) => (["ist", "soll"] as const).map((versteuerung) => ({ ...fall, versteuerung }))))(
    "$versteuerung: $name; nach der Erstattung steht die EÜR je KOST1 auf null",
    async ({ versteuerung, positionen, korrigiert, bezahlt }) => {
      await firma(u, { kontenrahmen: "SKR03", versteuerung });
      const storniere = await bezahle(positionen, korrigiert);
      expect(await jeKost1()).toEqual(bezahlt);
      await storniere();
      expect(await einnahmen()).toEqual({});
      expect(await jeKost1()).toEqual({});
    },
    60_000,
  );

  // Bei 250,00 € bucht die Zahlung 28,72 € Umsatzsteuer auf A und 8,61 € auf B; nach dem Entgelt geteilt wären es 28,71 und 8,62 €
  it.each([25_000, 14_000, 12_000])(
    "ist, %i Cent bezahlt: Die Erstattung nimmt die Umsatzsteuer je KOST1 auf den Cent zurück",
    async (bezahlt) => {
      await firma(u, { kontenrahmen: "SKR04", versteuerung: "ist" });
      const dritte: Position = { netto: 10_000, satz: 1900, kost1: "B" };
      const storniere = await bezahle([A19, { netto: 30_000, satz: 1900, kost1: "B" }, dritte], [minus(dritte), { ...dritte, satz: 700 }], bezahlt);
      await storniere();
      expect(await umsatzsteuerJeKost1()).toEqual([]);
      expect(await jeKost1()).toEqual({});
    },
    60_000,
  );
});
