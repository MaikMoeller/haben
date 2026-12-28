import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { ACTOR, firma, kunde } from "./test-liquiditaet.ts";

/* Ratenzahlung (#4065) zu einer Anforderung der GmbH (Leistung noch nicht erbracht): auch sie steht je Rate in Posten und Vorschau */
describe.skipIf(!testDatabaseUrl)("Raten einer Anforderung der GmbH (Postgres, #4065)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  let reports: typeof import("../auswertungen/index.ts");
  let offene: typeof import("./offene-posten.ts");
  let kontext: typeof import("./kontext.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
    reports = await import("../auswertungen/index.ts");
    offene = await import("./offene-posten.ts");
    kontext = await import("./kontext.ts");
  }, 120_000);
  afterAll(async () => {
    await sql?.end();
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("kommt zu den vereinbarten Terminen (%s, %s)", async (kontenrahmen, versteuerung) => {
    await firma(sql, { rechtsform: "gmbh", kontenrahmen, versteuerung });
    const draft = await rechnungen.createDraft(ACTOR, {
      contactId: await kunde(contacts),
      issueDate: "2026-11-02",
      serviceFrom: "2027-02-01",
      serviceTo: "2027-02-28",
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Wartung Februar", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const }],
    });
    const { id } = await rechnungen.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);
    await rechnungen.ratenzahlungVereinbaren(
      ACTOR,
      {
        invoiceId: id,
        installments: [
          { dueDate: "2026-12-01", amount: 50_000 },
          { dueDate: "2027-01-04", amount: 69_000 },
        ],
      },
      "2026-11-20",
    );
    const { advanceRequests, receivables } = await reports.openPositions("2026-11-20");
    expect(receivables).toEqual([]);
    expect(advanceRequests.map((p) => [p.id, p.dueDate, p.open, p.daysOverdue, p.rate])).toEqual([
      [id, "2026-12-01", 50_000, -11, { nr: 1, von: 2 }],
      [id, "2027-01-04", 69_000, -45, { nr: 2, von: 2 }],
    ]);
    const posten = await offene.offenePostenPosten(await kontext.ladeKontext("2026-11-20", "13w"), { ueberfaellige: true });
    expect(posten.map((p) => [p.quelle.id, p.datum, p.betrag, p.richtung])).toEqual([
      [id, "2026-12-01", 50_000, "ein"],
      [id, "2027-01-04", 69_000, "ein"],
    ]);
  });
});
