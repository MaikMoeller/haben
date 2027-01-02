import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { TERMIN_VERALTET } from "../../../lib/vertragslaufzeit-eingabe.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/* Laufzeit und Kündigung an der wiederkehrenden Rechnung (#4050); dieselben Angaben wie am Dauerbeleg (dauerbeleg-kuendigung.test.ts) */

const ACTOR = "test-user";
const HEUTE = "2026-12-26";
const LAUFZEIT = { minTermEnd: "2027-06-30", renewalMonths: null, noticePeriod: "P6W" };
const ENDE = "2027-06-30";

describe.skipIf(!testDatabaseUrl)("Laufzeit und Kündigung der wiederkehrenden Rechnung (Postgres)", () => {
  let sql: postgres.Sql;
  let recurring: typeof import("./recurring.ts");
  let kuendigung: typeof import("./recurring-kuendigung.ts");
  let contactId: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    recurring = await import("./recurring.ts");
    kuendigung = await import("./recurring-kuendigung.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(sql)`truncate invoice_lines, invoices, recurring_invoices, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, iban)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'DE89370400440532013000')`;
    const { createContact } = await import("../stammdaten/contacts.ts");
    const anschrift = { strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    const leer = { email: "", ustId: "", iban: "", leitwegId: "", defaultFormat: null };
    contactId = (await createContact(ACTOR, { kundennummer: "10001", name: "Rheinpixel GmbH", ...anschrift, ...leer })).id;
  });

  type Eingabe = import("./recurring.ts").RecurringInput;
  const wartung = (felder: Partial<Eingabe> = {}): Eingabe => ({
    name: "Wartungsvertrag Rheinpixel",
    active: true,
    contactId,
    format: "zugferd",
    paymentTermDays: 14,
    note: "",
    taxTreatment: "regulaer",
    exemptionReason: "",
    lines: [{ description: "Wartung", quantity: 1000, unit: "Psch.", unitPrice: 89_00, taxRate: 1900 }],
    recurrence: "P1M",
    nextDate: "2026-12-31",
    endDate: null,
    servicePeriod: "laufend",
    mode: "entwurf",
    laufzeit: LAUFZEIT,
    ...felder,
  });
  const zeile = async (id: string) =>
    (
      await sql`select min_term_end::text, renewal_months, notice_period, notice_done_for::text, end_date::text, active, next_date::text, updated_at
        from recurring_invoices where id = ${id}`
    )[0]!;
  const abhaken = (id: string, endeEintragen = false, heute = HEUTE) =>
    kuendigung.recurringKuendigungAbhaken(ACTOR, { id, vertragsende: ENDE, endeEintragen }, heute);

  it("speichert die Angaben und lässt sie stehen, wenn eine Eingabe sie nicht nennt", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung());
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, renewal_months: null, notice_period: "P6W", notice_done_for: null });
    const { laufzeit: _, ...ohne } = wartung({ name: "Wartung neu" });
    await recurring.updateRecurring(ACTOR, id, ohne);
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, notice_period: "P6W" });
  });

  it("Abhaken ändert nur den Haken; der Lauf und seine Rechnungen bleiben, wie sie sind", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung());
    await recurring.runDueRecurring("2026-12-31", kleinunternehmerStand);
    const rechnungen = () => sql`select * from invoices order by id`;
    const [vorher, rechnungenVorher] = [await zeile(id), await rechnungen()];
    expect(rechnungenVorher).toHaveLength(1);

    await abhaken(id);
    expect(await zeile(id)).toEqual({ ...vorher, notice_done_for: ENDE });
    expect(await rechnungen()).toEqual(rechnungenVorher);

    await kuendigung.recurringKuendigungOeffnen(ACTOR, id);
    expect(await zeile(id)).toEqual(vorher);
  });

  it("mit Ende läuft die Vorlage bis zum Vertragsende weiter, liegt nichts mehr davor, ist sie gleich inaktiv", async () => {
    const monatlich = await recurring.createRecurring(ACTOR, wartung());
    await abhaken(monatlich.id, true);
    expect(await zeile(monatlich.id)).toMatchObject({ end_date: ENDE, active: true });
    const jaehrlich = await recurring.createRecurring(ACTOR, wartung({ recurrence: "P1Y", nextDate: "2027-07-01" }));
    await abhaken(jaehrlich.id, true);
    expect(await zeile(jaehrlich.id)).toMatchObject({ end_date: ENDE, active: false });
  });

  it("im Nachhinein abgerechnet entsteht auch die Rechnung über den letzten Zeitraum (#4643)", async () => {
    const jaehrlich = await recurring.createRecurring(ACTOR, wartung({ recurrence: "P1Y", nextDate: "2027-07-01", servicePeriod: "vorher" }));
    await abhaken(jaehrlich.id, true);
    expect(await zeile(jaehrlich.id)).toMatchObject({ end_date: "2027-07-01", notice_done_for: ENDE, active: true });
    await recurring.runDueRecurring("2027-07-01", kleinunternehmerStand);
    expect(await sql`select service_from::text, service_to::text from invoices`).toEqual([{ service_from: "2026-07-01", service_to: ENDE }]);
    expect(await zeile(jaehrlich.id)).toMatchObject({ active: false });
  });

  it("im Nachhinein und monatlich endet die Abrechnung mit dem letzten Vertragsmonat (#4643)", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung({ nextDate: "2027-01-01", servicePeriod: "vorher" }));
    await abhaken(id, true);
    await recurring.runDueRecurring("2027-12-31", kleinunternehmerStand);
    const rechnungen = await sql`select service_to::text as bis from invoices order by service_to`;
    expect(rechnungen).toHaveLength(7);
    expect(rechnungen.at(-1)).toEqual({ bis: ENDE });
  });

  it("der Haken übersteht das Speichern des Formulars, das die Laufzeit immer mitschickt", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung());
    await abhaken(id);
    await recurring.updateRecurring(ACTOR, id, wartung({ name: "Wartung neu" }));
    expect(await zeile(id)).toMatchObject({ min_term_end: ENDE, notice_done_for: ENDE });
  });

  it("mit Ende: Eine Rechnung am Tag des Vertragsendes entsteht noch", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung({ nextDate: ENDE }));
    await abhaken(id, true);
    expect(await zeile(id)).toMatchObject({ end_date: ENDE, active: true });
    await recurring.runDueRecurring(ENDE, kleinunternehmerStand);
    expect(await sql`select id from invoices`).toHaveLength(1);
  });

  it("mit Ende steigt updatedAt, daran erkennt ein laufender Lauf die Änderung", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung());
    const vorher = await zeile(id);
    await abhaken(id, true);
    expect((await zeile(id)).updated_at).not.toBe(vorher.updated_at);
  });

  it("hakt weder einen vergangenen Termin ab noch den einer inaktiven Vorlage", async () => {
    const { id } = await recurring.createRecurring(ACTOR, wartung());
    // Sechs Wochen vor dem 30.06. ist der 19.05.
    await expect(abhaken(id, false, "2027-05-20")).rejects.toThrow(TERMIN_VERALTET);
    await abhaken(id, false, "2027-05-19");
    await recurring.updateRecurring(ACTOR, id, wartung({ active: false }));
    await expect(abhaken(id)).rejects.toThrow("Die Vorlage ist nicht aktiv.");
  });
});
