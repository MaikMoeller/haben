import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, belegangaben, bucheBeleg, firma, umgebung, umsatz } from "../auswertungen/test-aufladung.ts";
import { type KontierteEingabe, mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Jahresaufstellung Arbeitszimmer mit einem Nachlass eines Dritten (#1895): Der Beleg zählt wie ganz bezahlt, der Nachlass
 * steht als eigene Zeile, die den Aufwand mindert. So ergibt das Blatt die Anlage EÜR. Beträge erfunden:
 * 319,00 € mit 50,93 € Vorsteuer, gezahlt 294,00 €, Gutschein 25,00 €.
 */
describe.skipIf(!testDatabaseUrl)("Arbeitszimmer-Aufstellung: Nachlass eines Dritten (Postgres)", { timeout: 60_000 }, () => {
  const u = umgebung();
  const beleg = () => bucheBeleg(u, mitKontierung({ ...belegangaben("2025-12-05", 268_07, 50_93), category: "arbeitszimmer" }));
  const zahleMitRest = async (documentId: string, tag: string, betrag: number) => {
    const transactionId = await umsatz(u, tag, -betrag, "Kauf im Marktplatz");
    await u.bank.allocateWithRest(actor, { transactionId, target: { kind: "document", documentId }, rest: "nachlassDritter" });
    return transactionId;
  };
  /** Zeilen des Jahres als Datum, Bezeichnung und Aufwand; ihre Summe ist die Anlage EÜR, ohne Hinweis auf eine Differenz */
  async function blatt(jahr: number) {
    const { arbeitszimmerAufstellungJahr } = await import("./arbeitszimmer-aufstellung.ts");
    const { euerYear } = await import("./annual.ts");
    const b = (await arbeitszimmerAufstellungJahr(jahr))!;
    const zeilen = b.halbjahre.flatMap((h) => h.monate.flatMap((m) => m.zeilen));
    const summe = zeilen.reduce((s, z) => s + z.betrieblich, 0);
    expect({ summe, hinweise: b.hinweise.filter((h) => h.startsWith("Abgleich")) }).toEqual({
      summe: (await euerYear(jahr)).figures.arbeitszimmer ?? 0,
      hinweise: [],
    });
    return { summe, nachlass: zeilen.filter((z) => z.bezeichnung.startsWith("Nachlass")).map((z) => [z.datum, z.netto, z.steuer, z.brutto, z.betrieblich]) };
  }

  it.each(["SKR03", "SKR04"] as const)("%s: eigene Zeile über den Gutschein, zusammen die Anlage EÜR", async (kr) => {
    await firma(u, kr);
    await zahleMitRest(await beleg(), "2026-01-06", 294_00);
    expect(await blatt(2026)).toEqual({ summe: 243_07, nachlass: [["2026-01-06", -25_00, 0, -25_00, -25_00]] });
  });

  it("Rate im Vorjahr, Rest mit Nachlass im nächsten: jedes Blatt ergibt sein Jahr", async () => {
    await firma(u);
    const id = await beleg();
    await u.bank.allocate(actor, { kind: "document", transactionId: await umsatz(u, "2025-12-10", -100_00, "Rate"), documentId: id, amount: -100_00 });
    await zahleMitRest(id, "2026-01-06", 194_00);
    const [erstes, zweites] = [await blatt(2025), await blatt(2026)];
    expect([erstes.nachlass, zweites.nachlass.length, erstes.summe + zweites.summe]).toEqual([[], 1, 243_07]);
  });

  it.each([
    ["SKR03", "SKR04"],
    ["SKR04", "SKR03"],
  ] as const)("Wechsel von %s zu %s zwischen Beleg und Zahlung: der Nachlass bleibt auf dem Blatt", async (vorher, nachher) => {
    await firma(u, vorher);
    const id = await beleg();
    await u.sql`update company set kontenrahmen = ${nachher}`;
    await zahleMitRest(id, "2026-01-06", 294_00);
    expect(await blatt(2026)).toMatchObject({ summe: 243_07, nachlass: [["2026-01-06", -25_00, 0, -25_00, -25_00]] });
  });

  it("Zuordnung aufgehoben: Nachlass und Gegenzeile heben sich auf", async () => {
    await firma(u);
    const transactionId = await zahleMitRest(await beleg(), "2026-01-06", 294_00);
    const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    await u.bank.reverseAllocation(actor, zuordnung!.id);
    const { summe, nachlass } = await blatt(2026);
    expect([summe, nachlass.reduce((s, z) => s + Number(z[4]), 0)]).toEqual([0, 0]);
  });

  it("Beleg im Folgejahr storniert: der Nachlass steht auf keinem Blatt", async () => {
    await firma(u);
    const id = await bucheBeleg(u, mitKontierung({ ...belegangaben("2025-12-05", 268_07, 50_93), category: "arbeitszimmer" }));
    const transactionId = await zahleMitRest(id, "2025-12-06", 294_00);
    await u.sql`insert into vat_returns (year, month, status) values (2025, 12, 'sent')`;
    const [zuordnung] = await u.sql<{ id: string }[]>`select id from allocations where transaction_id = ${transactionId}`;
    const { cancelDocument } = await import("../belege/cancellation.ts");
    await cancelDocument(actor, id, { allocationIds: [zuordnung!.id], reason: "falsch erfasst" }, "2026-03-10");
    // Ohne Zeilen gibt es kein Blatt
    const { arbeitszimmerAufstellungJahr } = await import("./arbeitszimmer-aufstellung.ts");
    expect([await arbeitszimmerAufstellungJahr(2025), await arbeitszimmerAufstellungJahr(2026)]).toEqual([null, null]);
  });

  it("zwei Kostenstellen und eine Rate im Vorjahr: auf den Cent die Anlage EÜR", async () => {
    await firma(u);
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const position = async (code: string, net: number) => ({
      category: "arbeitszimmer" as const,
      taxRate: 1900 as const,
      net,
      kost1Id: await createCostCenter(actor, { dimension: "kost1", code, name: code }),
    });
    const positions = [await position("A", 86_58), await position("B", 37_85)] as KontierteEingabe["positions"];
    const id = await bucheBeleg(u, mitKontierung({ ...belegangaben("2025-12-01", 124_43, 23_64), category: "arbeitszimmer", positions }));
    await u.bank.allocate(actor, { kind: "document", transactionId: await umsatz(u, "2025-12-02", -35_98, "Rate"), documentId: id, amount: -35_98 });
    await zahleMitRest(id, "2026-01-05", 86_13);
    // blatt() vergleicht jedes Jahr mit der Anlage EÜR
    expect((await blatt(2025)).summe + (await blatt(2026)).summe).toBe(124_43 - (148_07 - 35_98 - 86_13));
  });
});
