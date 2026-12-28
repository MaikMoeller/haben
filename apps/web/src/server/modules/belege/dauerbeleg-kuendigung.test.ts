import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { TERMIN_VERALTET } from "../../../lib/vertragslaufzeit-eingabe.ts";

/*
 * Laufzeit und Kündigung am Dauerbeleg (#4050): Software für 588 € im Jahr, verlängert sich jeden Mai um 12 Monate, 3 Monate
 * Kündigungsfrist. Die Termine selbst rechnet packages/core/src/vertragslaufzeit.test.ts nach.
 */

const ACTOR = "test-user";
const HEUTE = "2026-12-26";
const LAUFZEIT = { minTermEnd: "2027-04-30", renewalMonths: 12, noticePeriod: "P3M" };
const ENDE = "2027-04-30";

describe.skipIf(!testDatabaseUrl)("Laufzeit und Kündigung am Dauerbeleg (Postgres)", () => {
  let sql: postgres.Sql;
  let dauer: typeof import("./dauerbelege.ts");
  let kuendigung: typeof import("./dauerbeleg-kuendigung.ts");
  let lauf: typeof import("./dauerbelege-lauf.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    dauer = await import("./dauerbelege.ts");
    kuendigung = await import("./dauerbeleg-kuendigung.ts");
    lauf = await import("./dauerbelege-lauf.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate document_amounts, documents, recurring_documents, company cascade`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
  });

  type Eingabe = import("./dauerbelege.ts").DauerbelegInput;
  const software = (felder: Partial<Eingabe> = {}): Eingabe => ({
    name: "Buchhaltungssoftware",
    supplierName: "Cloudwerk GmbH",
    supplierUstId: "",
    reference: "",
    payment: "bank",
    amounts: [{ category: "software", taxRate: 1900, net: 494_12, tax: 93_88 }],
    taxShown: true,
    note: "",
    recurrence: "P1Y",
    nextDate: "2027-05-01",
    startDate: "2025-05-01",
    endDate: null,
    dueDays: 0,
    laufzeit: LAUFZEIT,
    ...felder,
  });
  const datei = { bytes: new TextEncoder().encode("%PDF-1.4\n% Vertrag Software\n%%EOF\n"), filename: "vertrag.pdf" };
  const anlegen = (felder: Partial<Eingabe> = {}) => dauer.createDauerbeleg(ACTOR, software(felder), datei);
  const zeile = async (id: string) =>
    (
      await sql`select min_term_end::text, renewal_months, notice_period, notice_done_for::text, end_date::text, status, next_date::text, updated_at
        from recurring_documents where id = ${id}`
    )[0]!;
  const abhaken = (id: string, felder: { vertragsende?: string; endeEintragen?: boolean; heute?: string } = {}) =>
    kuendigung.dauerbelegKuendigungAbhaken(
      ACTOR,
      { id, vertragsende: felder.vertragsende ?? ENDE, endeEintragen: felder.endeEintragen ?? false },
      felder.heute ?? HEUTE,
    );

  it("speichert die drei Angaben und lässt sie stehen, wenn eine Eingabe sie nicht nennt", async () => {
    const { id } = await anlegen();
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, renewal_months: 12, notice_period: "P3M", notice_done_for: null });
    const { laufzeit: _, ...ohne } = software({ name: "Software neu" });
    await dauer.updateDauerbeleg(ACTOR, id, ohne, null);
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, renewal_months: 12, notice_period: "P3M" });
  });

  it("ohne Laufzeit bleibt alles leer, und geleerte Angaben nehmen den Haken mit", async () => {
    const leer = { minTermEnd: null, renewalMonths: null, noticePeriod: null };
    const ohne = await anlegen({ laufzeit: undefined });
    expect(await zeile(ohne.id)).toMatchObject({ min_term_end: null, renewal_months: null, notice_period: null, notice_done_for: null });
    const { id } = await anlegen({ name: "Mit Laufzeit" });
    await abhaken(id);
    await dauer.updateDauerbeleg(ACTOR, id, software({ laufzeit: leer }), null);
    expect(await zeile(id)).toMatchObject({ min_term_end: null, notice_period: null, notice_done_for: null });
  });

  it.each([
    ["Frist ohne Mindestlaufzeit", { minTermEnd: null, renewalMonths: null, noticePeriod: "P3M" }, /Mindestlaufzeit fehlt/],
    ["Mindestlaufzeit ohne Frist", { minTermEnd: ENDE, renewalMonths: 12, noticePeriod: null }, /Kündigungsfrist fehlt/],
    ["Frist in Tagen", { minTermEnd: ENDE, renewalMonths: 12, noticePeriod: "P30D" }, /1 und 99 Wochen oder Monaten/],
    ["Verlängerung um null Monate", { minTermEnd: ENDE, renewalMonths: 0, noticePeriod: "P3M" }, /zwischen 1 und 120 Monaten/],
  ])("lehnt ab: %s", async (_fall, laufzeit, meldung) => {
    await expect(anlegen({ laufzeit })).rejects.toThrow(meldung);
  });

  it.each([
    ["Frist ohne Mindestlaufzeit", { notice_period: "P3M", min_term_end: null }, "recurring_documents_contract_term"],
    ["Frist in Tagen", { notice_period: "P30D", min_term_end: ENDE }, "recurring_documents_notice_period"],
    ["Verlängerung um 121 Monate", { notice_period: "P3M", min_term_end: ENDE, renewal_months: 121 }, "recurring_documents_renewal_months"],
  ])("auch die Datenbank lehnt ab: %s", async (_fall, spalten, bedingung) => {
    const { id } = await anlegen({ laufzeit: undefined });
    await expect(sql`update recurring_documents set ${sql(spalten)} where id = ${id}`).rejects.toThrow(bedingung);
  });

  it("Abhaken ändert nur den Haken; Betrag, Termin, Ende und Belege bleiben", async () => {
    const { id } = await anlegen({ recurrence: "P1M", nextDate: "2026-12-01" });
    await lauf.runDueDauerbelege(HEUTE);
    const belege = () => sql`select * from documents order by id`;
    const [vorher, belegeVorher] = [await zeile(id), await belege()];
    expect(belegeVorher).toHaveLength(1);

    await abhaken(id);
    expect(await zeile(id)).toEqual({ ...vorher, notice_done_for: ENDE });
    expect(await belege()).toEqual(belegeVorher);

    await kuendigung.dauerbelegKuendigungOeffnen(ACTOR, id);
    expect(await zeile(id)).toEqual(vorher);
  });

  it("mit Ende: Der letzte Beleg entsteht noch, danach endet der Dauerbeleg mit dem Lauf", async () => {
    const { id } = await anlegen({ recurrence: "P1M", nextDate: "2027-04-01" });
    await abhaken(id, { endeEintragen: true });
    expect(await zeile(id)).toMatchObject({ end_date: ENDE, status: "aktiv" });
    await lauf.runDueDauerbelege("2027-06-01");
    expect((await sql`select document_date::text from documents`).map((b) => b.document_date)).toEqual(["2027-04-01"]);
    expect(await zeile(id)).toMatchObject({ status: "beendet" });
  });

  it("mit Ende, der nächste Beleg läge danach: Der Dauerbeleg ist gleich beendet", async () => {
    const { id } = await anlegen();
    await abhaken(id, { endeEintragen: true });
    expect(await zeile(id)).toMatchObject({ end_date: ENDE, status: "beendet", notice_done_for: ENDE });
    await expect(abhaken(id)).rejects.toThrow("Der Dauerbeleg ist beendet.");
  });

  it("der Haken übersteht das Speichern des Formulars, das die Laufzeit immer mitschickt", async () => {
    const { id } = await anlegen();
    await abhaken(id);
    await dauer.updateDauerbeleg(ACTOR, id, software({ name: "Software neu" }), null);
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, notice_done_for: ENDE });
  });

  it("mit Ende: Ein Beleg am Tag des Vertragsendes entsteht noch", async () => {
    const { id } = await anlegen({ recurrence: "P1M", nextDate: ENDE });
    await abhaken(id, { endeEintragen: true });
    expect(await zeile(id)).toMatchObject({ end_date: ENDE, status: "aktiv" });
    await lauf.runDueDauerbelege(ENDE);
    expect((await sql`select document_date::text from documents`).map((b) => b.document_date)).toEqual([ENDE]);
  });

  it("mit Ende steigt updatedAt, sonst überschriebe das offene Formular das Ende beim nächsten Speichern", async () => {
    const { id } = await anlegen({ recurrence: "P1M", nextDate: "2027-04-01" });
    const vorher = await zeile(id);
    await abhaken(id, { endeEintragen: true });
    expect((await zeile(id)).updated_at).not.toBe(vorher.updated_at);
  });

  it("hakt nur den Termin ab, der gerade gilt", async () => {
    const { id } = await anlegen();
    // Am 31.01. geht es noch, am 01.02. hat sich der Vertrag bis Ende April 2028 verlängert
    await expect(abhaken(id, { heute: "2027-02-01" })).rejects.toThrow(TERMIN_VERALTET);
    await abhaken(id, { heute: "2027-01-31" });
    await abhaken(id, { heute: "2027-02-01", vertragsende: "2028-04-30" });
    expect(await zeile(id)).toMatchObject({ notice_done_for: "2028-04-30" });
    const ohne = await anlegen({ name: "Ohne", laufzeit: undefined });
    await expect(abhaken(ohne.id)).rejects.toThrow(TERMIN_VERALTET);
  });

  it("die Mindestlaufzeit endet nicht vor dem Vertragsbeginn, sonst ließe sich ihr Ende später nicht eintragen", async () => {
    await expect(anlegen({ startDate: "2027-05-01" })).rejects.toThrow("Die Mindestlaufzeit endet vor dem Vertragsbeginn.");
    const { id } = await anlegen();
    // Auch ein späterer Beginn ohne die Angaben zur Laufzeit gilt gegen die gespeicherte
    await expect(dauer.updateDauerbeleg(ACTOR, id, software({ startDate: "2027-05-01", laufzeit: undefined }), null)).rejects.toThrow("vor dem Vertragsbeginn");
  });

  it("Vorlage ohne Angabe zum Beginn: Haben setzt ihn auf den ersten Termin, das Vertragsende davor lehnt es ab", async () => {
    const { id } = await anlegen({ startDate: undefined });
    await expect(abhaken(id, { endeEintragen: true })).rejects.toThrow("Der Vertragsbeginn liegt nach dem Vertragsende.");
    expect(await zeile(id)).toMatchObject({ end_date: null, notice_done_for: null });
  });

  it("steht mit Person im Änderungsprotokoll", async () => {
    const { id } = await anlegen();
    await abhaken(id);
    const [eintrag] = await sql`select actor, new_value->>'notice_done_for' as haken from audit_log
      where table_name = 'recurring_documents' and row_id = ${id} order by id desc limit 1`;
    expect(eintrag).toMatchObject({ actor: ACTOR, haken: ENDE });
  });
});
