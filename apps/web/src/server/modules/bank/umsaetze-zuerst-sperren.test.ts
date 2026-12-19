import { type ImportBatch, type ParsedTransaction, statementFromBatch } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { ACTOR, sperrtest, type Vorgang } from "../../testdaten/test-banksperren.ts";

/*
 * Sperrreihenfolge rund um Bankumsätze: erst das Konto, dann alle seine Umsätze nach ID, dann Beleg oder Rechnung, dann das
 * Änderungsprotokoll. Die Fälle lassen zwei Vorgänge so ineinanderlaufen, dass eine andere Reihenfolge einen Deadlock (40P01) ergibt.
 */

describe.skipIf(!testDatabaseUrl)("Umsätze vor Beleg und Änderungsprotokoll sperren (Postgres)", { timeout: 30_000 }, () => {
  let sql: postgres.Sql;
  let bank: typeof import("./index.ts");
  let vertrag: typeof import("./import-batch.ts");
  let belege: typeof import("../belege/index.ts");
  let withActor: typeof import("../../db/actor.ts").withActor;
  let nummer = 0;
  const { einrichten, zeile, kontoMit, umsatzIn, gleichzeitig, protokoll, festeRechnung, zuordnung, gebuchterBeleg } = sperrtest();

  beforeAll(async () => {
    ({ sql, bank, belege } = await einrichten("SKR03", "ist"));
    vertrag = await import("./import-batch.ts");
    ({ withActor } = await import("../../db/actor.ts"));
  }, 60_000);

  afterAll(() => sql?.end());

  const kontosperre = (id: string) => (halter: postgres.TransactionSql) => halter`select id from bank_accounts where id = ${id} for update`;
  const umsatz = (id: string) => (halter: postgres.TransactionSql) => halter`select id from bank_transactions where id = ${id} for update`;

  const speichern = (format: "enablebanking" | "paypal-csv", konto: string, transactions: ParsedTransaction[]) => () =>
    withActor(ACTOR, (tx) =>
      bank.storeStatement(
        tx,
        {
          format,
          currency: "EUR",
          periodFrom: "2026-10-14",
          periodTo: "2026-10-22",
          transactions: transactions.map((t, index) => ({ ...t, index })),
          warnings: [],
        },
        { filename: "Abruf", sha256: `abruf-${++nummer}` },
        konto,
      ),
    );

  type Bewegung = ReturnType<typeof bewegung>;
  const bewegung = (sourceEventId: string, bookingDate: string, amount = 10_00) => ({
    sourceEventId,
    component: "main",
    bookingDate,
    amount,
    currency: "EUR",
    kind: "payment",
    purpose: "Zahlung",
    counterpartyName: "Muster GmbH",
    references: {},
  });

  /** Lieferung eines Zahlungsdienstleisters nach dem Importvertrag */
  function lieferung(provider: string, externalAccountId: string, movements: Bewegung[]) {
    const idempotencyKey = `${provider}-${++nummer}`;
    const batch = {
      contractVersion: 1,
      provider,
      externalAccountId,
      idempotencyKey,
      fetchedAt: "2026-10-22T23:00:00+02:00",
      coverage: { from: "2026-10-14", to: "2026-10-22" },
      part: { fetchId: idempotencyKey, index: 0, last: true },
      movements,
      balances: [],
      unsupported: [],
    } as unknown as ImportBatch;
    return { batch, ...statementFromBatch(batch, "psp") };
  }

  /** Umsatz genau so, wie ein Abruf ihn aus der Bewegung speichert */
  const zeileVon = (b: Bewegung) => lieferung("psp", "", [b]).statement.transactions[0]!;

  function abruf(provider: "stripe" | "paypal", konto: string, movements: Bewegung[]): Vorgang {
    const { batch, statement, eventOf } = lieferung(provider, konto, movements);
    const binding = { provider, externalAccountId: konto, accountKind: "psp" as const };
    const source = { filename: "Abruf", sha256: batch.idempotencyKey };
    return () => withActor(ACTOR, (tx) => vertrag.storeBatch(tx, { batch, binding, statement, eventOf, source }, konto));
  }

  async function stornieren(documentId: string): Promise<Vorgang> {
    const allocationIds = (await bank.documentBankAllocations(documentId)).map((a) => a.id);
    return () => belege.cancelDocument(ACTOR, documentId, { reason: "Falscher Beleg", allocationIds }, "2026-10-21");
  }

  describe("gegen einen Abruf, der dieselben Umsätze noch einmal liefert", () => {
    it("Aufheben", async () => {
      const bestand = [zeile("2026-10-19", "A1")];
      const { konto, ids } = await kontoMit("enablebanking", bestand);
      await bank.allocate(ACTOR, { kind: "privat", transactionId: ids[0]!, amount: 10_00 });
      const aufzuheben = await zuordnung(ids[0]!);
      const fehler = await gleichzeitig(protokoll, () => bank.reverseAllocation(ACTOR, aufzuheben, "2026-10-19"), speichern("enablebanking", konto, bestand));
      expect(fehler).toEqual([]);
    });

    it("Belegstorno mit zwei Zahlungen", async () => {
      const bestand = [zeile("2026-10-19", "S1", -60_00), zeile("2026-10-19", "S2", -59_00)];
      const { konto, ids } = await kontoMit("enablebanking", bestand);
      const documentId = await gebuchterBeleg();
      for (const [index, transactionId] of ids.entries())
        await bank.allocate(ACTOR, { kind: "document", documentId, transactionId, amount: bestand[index]!.amount });
      // Der Abruf liefert die Zahlung, die der Storno als zweite aufhebt: Dann hält er das Protokoll schon
      const zweite = (await bank.documentBankAllocations(documentId))[1]!.transactionId;
      const fehler = await gleichzeitig(protokoll, await stornieren(documentId), speichern("enablebanking", konto, [bestand[ids.indexOf(zweite)]!]));
      expect(fehler).toEqual([]);
    });

    it("mehrere Vorschläge bestätigen", async () => {
      const { bestaetigeVorschlaege } = await import("./bestaetigen.ts");
      const reparatur = (nr: number) => ({ ...zeile("2026-10-19", `Reparatur ${nr}`, 119_00), counterpartyName: "Erika Beispiel" });
      const bestand = [1, 2, 3, 4].map(reparatur);
      const { konto, ids } = await kontoMit("enablebanking", bestand);
      // Ab zwei gleichen Buchungen schlägt Haben sie für die übrigen vor
      for (const transactionId of ids.slice(0, 2))
        await bank.allocate(ACTOR, { kind: "kategorie", transactionId, amount: 119_00, kategorie: { kategorie: "erloese", steuersatz: 1900 } });
      const fehler = await gleichzeitig(protokoll, () => bestaetigeVorschlaege(ACTOR, ids.slice(2)), speichern("enablebanking", konto, [bestand[3]!]));
      expect(fehler).toEqual([]);
    });

    it("Zahlung mit Gebühr, deren Umsatz die kleinere Kennung hat", async () => {
      const { allocatePaymentWithFee } = await import("./zahlung-gebuehr.ts");
      const zahlung = bewegung("5XY12345AB678901C/T0006", "2026-10-19", 59_50);
      const gebuehr = { ...bewegung("5XY12345AB678901C/T0006-gebuehr", "2026-10-19", -1_50), kind: "fee" };
      const { konto, ids } = await kontoMit("paypal-api", [gebuehr, zahlung].map(zeileVon), "paypal");
      // Der erste Abruf verbindet beide Umsätze mit ihrer Bewegung, der zweite liefert sie noch einmal
      await abruf("paypal", konto, [gebuehr, zahlung])();
      const invoiceId = await festeRechnung(50_00);
      const zuordnen = () => allocatePaymentWithFee(ACTOR, { transactionId: ids[1]!, target: { kind: "invoice", invoiceId }, amount: 59_50 });
      expect(await gleichzeitig(umsatz(ids[0]!), abruf("paypal", konto, [gebuehr, zahlung]), zuordnen)).toEqual([]);
    });
  });

  describe("Belegstorno, während jemand am selben Umsatz arbeitet", () => {
    const geaendert = "Die Bankzuordnungen haben sich geändert. Lade den Beleg neu und bestätige den aktuellen Umfang.";

    async function teilbezahlt() {
      const { ids } = await kontoMit("fints", [zeile("2026-10-19", `T${nummer}`, -119_00)]);
      const documentId = await gebuchterBeleg();
      await bank.allocate(ACTOR, { kind: "document", documentId, transactionId: ids[0]!, amount: -60_00 });
      return { id: ids[0]!, documentId };
    }

    it("lehnt ab, wenn inzwischen mehr zugeordnet ist", async () => {
      const { id, documentId } = await teilbezahlt();
      const zuordnen = () => bank.allocate(ACTOR, { kind: "document", documentId, transactionId: id, amount: -30_00 });
      expect(await gleichzeitig(umsatz(id), zuordnen, await stornieren(documentId))).toEqual([geaendert]);
    });

    it("lehnt ab, wenn die Zuordnung inzwischen aufgehoben ist", async () => {
      const { id, documentId } = await teilbezahlt();
      const aufzuheben = await zuordnung(id);
      const aufheben = () => bank.reverseAllocation(ACTOR, aufzuheben, "2026-10-19");
      const halten = async (halter: postgres.TransactionSql) => {
        await umsatz(id)(halter);
        await halter`select id from allocations where id = ${aufzuheben} for update`;
      };
      expect(await gleichzeitig(halten, aufheben, await stornieren(documentId))).toEqual([geaendert]);
    });
  });

  describe("Konto vor seinen Umsätzen", () => {
    // Der Geldtransit braucht das Konto nicht und wird neben dem wartenden Vorgang fertig
    const ohneWarten = { zweiterWartet: false };
    const eingang = (ref: string, amount: number) => ({ ...zeile("2026-10-20", ref, amount), counterpartyName: "Stripe Payments Europe" });

    it("Storno eines Umsatzes von Hand gegen den ersten Abruf des Kontos", async () => {
      const { konto } = await kontoMit("hand", [], "stripe");
      const { transactionId } = await bank.umsatzEintragen(ACTOR, {
        id: crypto.randomUUID(),
        bankAccountId: konto,
        bookingDate: "2026-10-19",
        amount: 25_00,
        counterpartyName: "Muster GmbH",
        purpose: "Von Hand",
      });
      const abrufen = abruf("stripe", konto, [bewegung("txn_h1", "2026-10-19"), bewegung("txn_h2", "2026-10-21")]);
      expect(await gleichzeitig(kontosperre(konto), abrufen, () => bank.umsatzStornieren(ACTOR, transactionId))).toEqual([]);
    });

    it("Geldtransit gegen den ersten Abruf des Kontos", async () => {
      const { konto, ids } = await kontoMit("stripe-csv", [zeile("2026-10-19", "po_1", -50_00)], "stripe");
      const { ids: eingaenge } = await kontoMit("fints", [eingang("E1", 50_00)]);
      const verbinden = () => bank.allocateTransfer(ACTOR, { transactionId: eingaenge[0]!, counterpartId: ids[0]! });
      expect(await gleichzeitig(kontosperre(konto), abruf("stripe", konto, [bewegung("txn_g1", "2026-10-19")]), verbinden, ohneWarten)).toEqual([]);
    });

    it("zwei Geldtransite zwischen denselben Konten", async () => {
      // Kennungen: Auszahlung 1 < Eingang 1 und Eingang 2 < Auszahlung 2, jeder Geldtransit beginnt also bei einem anderen Konto
      const { konto, ids: auszahlungen } = await kontoMit("stripe-csv", [zeile("2026-10-19", "po_2", -10_00)], "stripe");
      const { ids: eingaenge } = await kontoMit("fints", [eingang("E2", 10_00), eingang("E3", 20_00)]);
      auszahlungen.push(await umsatzIn(konto, zeile("2026-10-19", "po_3", -20_00)));
      const verbinden = (i: number) => () => bank.allocateTransfer(ACTOR, { transactionId: eingaenge[i]!, counterpartId: auszahlungen[i]! });
      expect(await gleichzeitig(umsatz(eingaenge[0]!), verbinden(0), verbinden(1), ohneWarten)).toEqual([]);
    });

    it("Geldtransit gegen einen Abruf, der den Eingang noch einmal liefert", async () => {
      const { ids } = await kontoMit("stripe-csv", [zeile("2026-10-19", "po_4", -50_00)], "stripe");
      const { konto, ids: eingaenge } = await kontoMit("enablebanking", [eingang("E4", 50_00)]);
      const verbinden = () => bank.allocateTransfer(ACTOR, { transactionId: eingaenge[0]!, counterpartId: ids[0]! });
      expect(await gleichzeitig(protokoll, verbinden, speichern("enablebanking", konto, [eingang("E4", 50_00)]))).toEqual([]);
    });

    it("zweimal derselbe Geldtransit: Der zweite liest nach dem Warten den neuen Stand", async () => {
      const { ids } = await kontoMit("stripe-csv", [zeile("2026-10-19", "po_5", -50_00)], "stripe");
      const { ids: eingaenge } = await kontoMit("fints", [eingang("E5", 50_00)]);
      const verbinden = () => bank.allocateTransfer(ACTOR, { transactionId: eingaenge[0]!, counterpartId: ids[0]! });
      expect(await gleichzeitig(protokoll, verbinden, verbinden)).toEqual(["Beide Umsätze müssen noch ganz offen sein."]);
    });
  });

  it("ein Stripe-Abruf sperrt bekannte Umsätze nur und hält sie nicht als wieder geliefert fest", async () => {
    const bekannt = bewegung("txn_u1", "2026-10-19");
    const { konto } = await kontoMit("stripe-csv", [zeileVon(bekannt)], "stripe");
    await abruf("stripe", konto, [bekannt])();
    await abruf("stripe", konto, [bekannt, bewegung("txn_u2", "2026-10-20")])();
    const anzahl = async (tabelle: string) =>
      (await sql`select 1 from ${sql(tabelle)} x join bank_transactions t on t.id = x.transaction_id where t.bank_account_id = ${konto}`).length;
    expect({ verbunden: await anzahl("import_movements"), geliefert: await anzahl("bank_import_transactions") }).toEqual({ verbunden: 2, geliefert: 0 });
  });

  /** Je Importweg: ein gespeicherter Umsatz und der Abruf oder die Datei, die ihn wiedererkennt */
  const importwege: Record<string, () => Promise<{ id: string; importieren: Vorgang }>> = {
    "PayPal-Datei nach einem Abruf": async () => {
      const { konto, ids } = await kontoMit("paypal-api", [zeile("2026-10-18", "9XY12345AB678901C/T0006")], "paypal");
      return { id: ids[0]!, importieren: speichern("paypal-csv", konto, [{ ...zeile("2026-10-19", "9XY12345AB678901C"), purpose: "Aus Datei" }]) };
    },
    "erster PayPal-Abruf nach einer Datei mit anderem Buchungstag": async () => {
      const { konto, ids } = await kontoMit("paypal-csv", [zeile("2026-10-18", "8XY12345AB678901C")], "paypal");
      return { id: ids[0]!, importieren: abruf("paypal", konto, [bewegung("8XY12345AB678901C/T0006", "2026-10-19")]) };
    },
    "weiterer PayPal-Abruf nach einer Datei": async () => {
      const { konto, ids } = await kontoMit("paypal-csv", [zeile("2026-10-18", "7XY12345AB678901C")], "paypal");
      await abruf("paypal", konto, [bewegung("6XY12345AB678901C/T0006", "2026-10-15")])();
      return { id: ids[0]!, importieren: abruf("paypal", konto, [bewegung("7XY12345AB678901C/T0006", "2026-10-19")]) };
    },
    "erster Stripe-Abruf": async () => {
      const { konto, ids } = await kontoMit("stripe-csv", [zeileVon(bewegung("txn_1", "2026-10-19"))], "stripe");
      return { id: ids[0]!, importieren: abruf("stripe", konto, [bewegung("txn_1", "2026-10-19")]) };
    },
    "weiterer Stripe-Abruf": async () => {
      const { konto, ids } = await kontoMit("stripe-csv", [zeileVon(bewegung("txn_2", "2026-10-19"))], "stripe");
      await abruf("stripe", konto, [bewegung("txn_3", "2026-10-15")])();
      return { id: ids[0]!, importieren: abruf("stripe", konto, [bewegung("txn_2", "2026-10-19")]) };
    },
  };

  describe.each(Object.entries(importwege))("%s", (_, vorbereiten) => {
    it.each(["Zuordnen", "Aufheben"])("gegen %s am wiedererkannten Umsatz", async (art) => {
      const { id, importieren } = await vorbereiten();
      await bank.allocate(ACTOR, { kind: "privat", transactionId: id, amount: 4_00 });
      const aufzuheben = await zuordnung(id);
      const bearbeiten =
        art === "Zuordnen"
          ? () => bank.allocate(ACTOR, { kind: "privat", transactionId: id, amount: 6_00 })
          : () => bank.reverseAllocation(ACTOR, aufzuheben, "2026-10-19");
      expect(await gleichzeitig(protokoll, importieren, bearbeiten)).toEqual([]);
      const [wiedererkannt] = await sql<{ n: number }[]>`select (select count(*) from bank_duplicate_reviews where original_transaction_id = ${id})::int
        + (select count(*) from import_movements where transaction_id = ${id})::int as n`;
      expect(wiedererkannt!.n).toBe(1);
    });
  });
});
