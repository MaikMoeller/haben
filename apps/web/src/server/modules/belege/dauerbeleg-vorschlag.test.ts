import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

/* „Wiederkehrende Rechnung?“ am Beleg (#4479): wann Haben einen Dauerbeleg vorschlägt und wie man es abstellt */
describe.skipIf(!testDatabaseUrl)("Vorschlag an einer wiederkehrenden Rechnung (Postgres, #4479)", () => {
  let sql: postgres.Sql;
  let modul: typeof import("./dauerbeleg-vorschlag.ts");
  const HEUTE = "2026-12-31";
  const JAHR = { serviceFrom: "2026-11-01", serviceTo: "2027-11-01" };
  const IBAN = "DE02120300000000202051";

  beforeAll(async () => {
    sql = await setupTestDb();
    modul = await import("./dauerbeleg-vorschlag.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate documents, recurring_documents, contacts cascade`;
    await sql`delete from recurring_document_dismissals`;
  });

  const rechnung = (felder: Partial<Parameters<typeof modul.dauerbelegVorschlagen>[0]> = {}) => ({
    supplierName: "Beispiel Versicherung AG",
    supplierContactId: null,
    ...JAHR,
    ...felder,
  });

  async function kontakt(name: string) {
    const [row] = await sql<{ id: string }[]>`insert into contacts (name, is_supplier, is_customer, iban) values (${name}, true, false, ${IBAN}) returning id`;
    return row!.id;
  }

  async function dauerbeleg(supplierName: string, contactId: string | null = null, status = "aktiv") {
    await sql`insert into recurring_documents (name, status, supplier_name, supplier_contact_id, amounts, recurrence, anchor_day, next_date, sha256, filename, mime_type, size)
      values ('Vertrag', ${status}, ${supplierName}, ${contactId}, '[]'::jsonb, 'P1Y', 1, '2027-01-01', ${"a".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)`;
  }

  it("nur bei einem Leistungszeitraum von einem Jahr und mit Lieferant", async () => {
    expect(await modul.dauerbelegVorschlagen(rechnung(), HEUTE)).toBe(true);
    expect(await modul.dauerbelegVorschlagen(rechnung({ serviceTo: "2027-10-31" }), HEUTE)).toBe(true);
    expect(await modul.dauerbelegVorschlagen(rechnung({ serviceTo: "2026-11-30" }), HEUTE)).toBe(false);
    expect(await modul.dauerbelegVorschlagen(rechnung({ serviceFrom: null, serviceTo: null }), HEUTE)).toBe(false);
    expect(await modul.dauerbelegVorschlagen(rechnung({ supplierName: " " }), HEUTE)).toBe(false);
  });

  it("nur, solange der Zeitraum danach nicht auch vorbei ist: Eine ältere Rechnung gehört meist zu einem beendeten Vertrag", async () => {
    expect(await modul.dauerbelegVorschlagen(rechnung(), "2028-10-31")).toBe(true);
    expect(await modul.dauerbelegVorschlagen(rechnung(), "2028-11-01")).toBe(false);
  });

  it.each(["aktiv", "pausiert", "beendet"])("nicht mit einem Dauerbeleg zum selben Namen (%s)", async (status) => {
    await dauerbeleg("beispiel  versicherung ag", null, status);
    expect(await modul.dauerbelegVorschlagen(rechnung(), HEUTE)).toBe(false);
    expect(await modul.dauerbelegVorschlagen(rechnung({ supplierName: "Muster Versicherung AG" }), HEUTE)).toBe(true);
  });

  it("nicht mit einem Dauerbeleg zum selben Kontakt, auch wenn er anders heißt", async () => {
    const id = await kontakt("Beispiel Versicherung AG");
    await dauerbeleg("Beispiel Vers.", id);
    expect(await modul.dauerbelegVorschlagen(rechnung({ supplierName: "Beispiel", supplierContactId: id }), HEUTE)).toBe(false);
    // Ohne Kontakt am Beleg zählt der Name des Kontakts
    expect(await modul.dauerbelegVorschlagen(rechnung(), HEUTE)).toBe(false);
  });

  it("„Nicht mehr vorschlagen“ gilt für alle Rechnungen des Lieferanten und wird protokolliert", async () => {
    const [doc] = await sql<{ id: string }[]>`insert into documents (sha256, filename, mime_type, size, supplier_name)
      values (${"b".repeat(64)}, 'r.pdf', 'application/pdf', 1, 'Beispiel Versicherung AG') returning id`;
    await modul.dauerbelegZurRechnungNichtVorschlagen("test-user", doc!.id);
    await modul.dauerbelegZurRechnungNichtVorschlagen("test-user", doc!.id);
    expect(await sql`select counterparty from recurring_document_dismissals`).toEqual([{ counterparty: "name:beispiel versicherung ag" }]);
    expect(await modul.dauerbelegVorschlagen(rechnung(), HEUTE)).toBe(false);
    expect(await modul.dauerbelegVorschlagen(rechnung({ supplierName: "Muster Versicherung AG" }), HEUTE)).toBe(true);
    const [eintrag] = await sql`select actor from audit_log where table_name = 'recurring_document_dismissals' order by id desc limit 1`;
    expect(eintrag).toEqual({ actor: "test-user" });
  });

  it("nicht, wenn die Abbuchungen an die IBAN des Lieferanten nicht mehr vorgeschlagen werden (#4063)", async () => {
    const id = await kontakt("Beispiel Versicherung AG");
    await sql`insert into recurring_document_dismissals (counterparty) values (${`iban:${IBAN}`})`;
    expect(await modul.dauerbelegVorschlagen(rechnung({ supplierContactId: id }), HEUTE)).toBe(false);
  });

  it("ohne Lieferant am Beleg eine Meldung", async () => {
    await expect(modul.dauerbelegZurRechnungNichtVorschlagen("test-user", crypto.randomUUID())).rejects.toThrow("Der Beleg nennt keinen Lieferanten.");
  });
});
