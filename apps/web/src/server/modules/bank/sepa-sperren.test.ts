import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { sperrtest } from "../../testdaten/test-banksperren.ts";
import { ACCOUNT_IBAN, bookedEInvoice, contactInput, grundstand, KONTAKT_IBAN, RECHNUNG_IBAN, stand } from "../belege/test-iban-beleg.ts";

/* Reihenfolge der Sperren beim Erzeugen der SEPA-Datei (#915): erst die Belege, dann die Kontakte, je nach Kennung */
describe.skipIf(!testDatabaseUrl)("SEPA-Datei und gleichzeitige Änderungen (Postgres, #915)", { timeout: 60_000 }, () => {
  let bank: typeof import("./index.ts");
  let belege: typeof import("../belege/index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let sql: postgres.Sql;
  let sperren: ReturnType<typeof sperrtest>;
  const actor = "test-user";

  beforeAll(async () => {
    sql = await setupTestDb();
    sperren = sperrtest(sql);
    bank = await import("./index.ts");
    belege = await import("../belege/index.ts");
    stammdaten = await import("../stammdaten/index.ts");
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => grundstand(sql));

  /** Gebuchter Beleg eines Lieferanten mit der IBAN der E-Rechnung; das Konto steht schon, sonst wartet schon dessen Anlage */
  async function vorbereiten() {
    const lieferant = await stammdaten.createContact(actor, contactInput(RECHNUNG_IBAN));
    const beleg = await bookedEInvoice(lieferant.id);
    const { id: bankAccountId } = await bank.createAccount(actor, { name: "Geschäftskonto", iban: ACCOUNT_IBAN });
    const items = [{ documentId: beleg, skonto: false }];
    const datei = () => bank.createSepaTransfer(actor, { bankAccountId, executionDate: "2026-09-17", items }, new Date("2026-09-16T08:00:00Z"));
    return { lieferant, beleg, datei };
  }

  it("blockiert sich nicht mit der Vergabe der Personenkonten für mehrere Kontakte", async () => {
    const erster = await stammdaten.createContact(actor, { ...contactInput(""), name: "Erste GmbH" });
    const { lieferant, datei } = await vorbereiten();
    const vergeben = () =>
      stammdaten.vergibPersonenkonten(
        actor,
        [erster, lieferant].map(({ id }) => ({ contactId: id, rolle: "kreditor" as const })),
      );
    const halten = (halter: postgres.TransactionSql) => halter`select id from contacts where id = ${lieferant.id} for share`;
    expect(await sperren.gleichzeitig(halten, vergeben, datei, { zweiterWartet: false })).toEqual([]);
  });

  it("blockiert sich nicht mit dem Storno desselben Belegs", async () => {
    const { beleg, datei } = await vorbereiten();
    const storno = () => belege.cancelDocument(actor, beleg, { reason: "falscher Beleg" }, "2026-09-20");
    expect(await sperren.gleichzeitig(sperren.protokoll, datei, storno)).not.toContain("40P01");
  });

  it("wer währenddessen die Bankverbindung ändert, wartet und erfährt von der Überweisung", async () => {
    const { lieferant, datei } = await vorbereiten();
    const gesehen = await stand(lieferant.id);
    const aendern = () => stammdaten.setKontaktBankverbindungen(actor, { ...gesehen, bankverbindungen: [{ iban: KONTAKT_IBAN, bevorzugt: true }] });
    const ergebnis = await sperren.gleichzeitig(sperren.protokoll, datei, aendern);
    expect(ergebnis).toEqual([expect.stringContaining("ging schon eine Überweisung")]);
  });
});
