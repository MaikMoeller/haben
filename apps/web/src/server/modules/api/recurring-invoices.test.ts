import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

describe.skipIf(!testDatabaseUrl)("REST-API für wiederkehrende Vorlagen (#1899, #2431)", () => {
  let api: typeof import("./index.ts");
  type Scope = import("../mcp/index.ts").TokenScope;
  let mcp: typeof import("../mcp/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let createContactPerson: typeof import("../stammdaten/contact-persons.ts").createContactPerson;
  let sql: postgres.Sql;
  let createToken: string;
  let editToken: string;
  let readToken: string;
  let contactId: string;
  const actor = "test-user";
  const collection = "/rechnungen/wiederkehrend";
  const path = (id: string) => `${collection}/${id}`;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    await sql`insert into company (id, name) values (1, 'Testfirma')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
    ({ createContactPerson } = await import("../stammdaten/contact-persons.ts"));
    await mcp.setMcpEnabled(actor, true);
    const token = async (scopes: Scope[]) => (await mcp.createMcpToken({ name: "Test", days: 30, scopes }, new Date(), actor)).token;
    createToken = await token(["kontakte:schreiben", "rechnungen:vorlagen-anlegen"]);
    editToken = await token(["rechnungen:vorlagen-bearbeiten"]);
    readToken = await token(["rechnungen:entwuerfe"]);
    const contact = await call(createToken, "POST", "/kontakte", { name: "Testkunde" });
    expect(contact.status).toBe(201);
    contactId = (await contact.json()).id;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  function call(token: string, method: string, requestPath: string, body?: object) {
    return api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1${requestPath}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  function newTemplate(overrides: object = {}) {
    return {
      name: "Service",
      contactId,
      nextDate: "2026-01-31",
      recurrence: "P1M",
      note: "Alte Notiz",
      priceMode: "brutto",
      intro: "Alter Kopftext",
      lines: [{ description: "Service", quantity: 1000, unit: "Stk.", unitPrice: 5000, taxRate: 1900 }],
      ...overrides,
    };
  }

  async function create(overrides: object = {}) {
    const response = await call(createToken, "POST", collection, newTemplate(overrides));
    expect(response.status).toBe(201);
    return (await response.json()).id as string;
  }

  it("schreibt, ändert und liest freie Intervalle als ISO-8601-Text", async () => {
    const id = await create({ recurrence: "P4M", nextDate: "2027-01-31" });
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ recurrence: "P4M" });
    const updated = await call(editToken, "PATCH", path(id), { recurrence: "P3Y", nextDate: "2028-02-29", servicePeriod: "bis" });
    expect(updated.status).toBe(200);
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({
      recurrence: "P3Y",
      nextDate: "2028-02-29",
      servicePeriod: "bis",
    });
    const list = await (await call(readToken, "GET", `${collection}?status=pausiert&limit=200`)).json();
    expect(list.data).toEqual(expect.arrayContaining([expect.objectContaining({ id, recurrence: "P3Y" })]));
  });

  it("weist ungültige Intervalle und Kalenderüberläufe ab und prüft beim PATCH die ganze Vorlage", async () => {
    const id = await create({ recurrence: "P4M", nextDate: "2027-01-31" });
    for (const recurrence of ["P0M", "P-1Y", "P1.5M", "P3W", "P1Y1M", "P119988M"]) {
      expect((await call(createToken, "POST", collection, newTemplate({ recurrence }))).status).toBe(400);
      expect((await call(editToken, "PATCH", path(id), { recurrence })).status).toBe(400);
    }
    expect((await call(createToken, "POST", collection, newTemplate({ recurrence: "P3Y", nextDate: "9998-02-28" }))).status).toBe(422);
    expect((await call(editToken, "PATCH", path(id), { nextDate: "9999-09-01" })).status).toBe(422);
    expect((await call(createToken, "POST", collection, newTemplate({ recurrence: "P1W", nextDate: "9999-12-24", paymentTermDays: 30 }))).status).toBe(422);
    const nearLimit = await create({ recurrence: "P1W", nextDate: "9999-12-24", paymentTermDays: 0 });
    expect((await call(editToken, "PATCH", path(nearLimit), { paymentTermDays: 30 })).status).toBe(422);
    expect((await call(editToken, "PATCH", path(id), { nextDate: "0001-04-30", servicePeriod: "vorher" })).status).toBe(422);
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ recurrence: "P4M", nextDate: "2027-01-31" });
  });

  it("beschreibt dieselben Intervalle in OpenAPI für POST, PATCH und GET", () => {
    const { schemas } = api.openApiDocument().components;
    for (const name of ["RecurringInvoiceCreate", "RecurringInvoicePatch", "RecurringInvoice"]) {
      const { recurrence: field } = schemas[name]!.properties as Record<string, { pattern: string }>;
      expect(field).toMatchObject({ type: "string", pattern: expect.any(String) });
      const pattern = new RegExp(field!.pattern);
      for (const value of ["P4M", "P3Y", "P2W"]) expect(pattern.test(value)).toBe(true);
      for (const value of ["P0M", "P3W", "P9999Y"]) expect(pattern.test(value)).toBe(false);
    }
  });

  it("erhält interne Kostenstellen bei REST-Änderungen und weist das Ersetzen von Positionen ab", async () => {
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    const kost1Id = await createCostCenter(actor, { dimension: "kost1", code: "WARTUNG", name: "Wartung" });
    const [line] = newTemplate().lines;
    const id = await create();
    const original = (await rechnungen.getRecurring(id))!.recurring;
    await rechnungen.updateRecurring(actor, id, { ...original, lines: [{ ...line!, taxRate: 1900, kost1Id }] });
    const get = await call(readToken, "GET", path(id));
    expect(get.status).toBe(200);
    const dto = await get.json();
    expect(dto.lines[0]).not.toHaveProperty("kost1Id");
    expect((await call(editToken, "PATCH", path(id), { name: "Wartung Nord" })).status).toBe(200);
    const patch = await call(editToken, "PATCH", path(id), { lines: dto.lines });
    expect(patch.status).toBe(422);
    expect(await patch.json()).toMatchObject({ error: { code: "unprocessable", message: expect.stringContaining("Kostenstellen") } });
    expect((await rechnungen.getRecurring(id))?.recurring.lines[0]).toMatchObject({ kost1Id });

    const { schemas } = api.openApiDocument().components;
    for (const name of ["RecurringInvoiceCreate", "RecurringInvoicePatch", "RecurringInvoice"]) {
      const { lines } = schemas[name]!.properties as Record<string, { items: { properties: Record<string, unknown> } }>;
      expect(lines!.items.properties).toHaveProperty("description");
      expect(lines!.items.properties).not.toHaveProperty("kost1Id");
      expect(lines!.items.properties).not.toHaveProperty("kost2Id");
    }
  });

  it("ändert nur genannte Felder und erhält die in Haben gewählten Einstellungen", async () => {
    const id = await create();
    const mara = await createContactPerson(actor, contactId, { name: "Mara Beispiel" });
    await sql`update recurring_invoices set mode = 'festschreiben', send_by_mail = true, last_error = 'Letzter Lauf fehlgeschlagen',
                contact_person_id = ${mara} where id = ${id}`;
    const before = (await rechnungen.getRecurring(id))!.recurring;
    const response = await call(editToken, "PATCH", path(id), { name: "Neuer Name" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id, active: false, url: `http://localhost:3000${path(id)}` });
    const after = (await rechnungen.getRecurring(id))!.recurring;
    expect(after).toEqual({ ...before, name: "Neuer Name", updatedAt: after.updatedAt });
    expect(after).toMatchObject({ active: false, mode: "festschreiben", sendByMail: true, priceMode: "brutto", note: "Alte Notiz", contactPersonId: mara });
  });

  it("belegt Bestellung und Vertrag vom Kunden vor, liest und ändert alle Referenzen (#688)", async () => {
    const kunde = async (name: string, refs: object) => (await (await call(createToken, "POST", "/kontakte", { name, ...refs })).json()).id as string;
    const rahmen = await kunde("Rahmen GmbH", { buyerOrderReference: "B-RAHMEN", contractReference: "RV-1" });
    const andere = { projectReference: "P-4711", invoicedObjectIdentifier: "DE0001234567", invoicedObjectScheme: "AVE" };
    const id = await create({ contactId: rahmen, buyerOrderReference: "Abruf 17", ...andere });
    const lesen = async () => (await call(readToken, "GET", path(id))).json();
    expect(await lesen()).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "RV-1", tenderReference: "", ...andere });
    expect((await call(editToken, "PATCH", path(id), { tenderReference: "VG-3" })).status).toBe(200);
    expect(await lesen()).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "RV-1", tenderReference: "VG-3", ...andere });
    // Mit dem Kunden wechselt seine Vorgabe, die eigene Bestellnummer bleibt
    expect((await call(editToken, "PATCH", path(id), { contactId: await kunde("Andere GmbH", { contractReference: "RV-2" }) })).status).toBe(200);
    expect(await lesen()).toMatchObject({ buyerOrderReference: "Abruf 17", contractReference: "RV-2", tenderReference: "VG-3" });
    expect((await call(editToken, "PATCH", path(id), { invoicedObjectScheme: "Zähler" })).status).toBe(400);
  });

  it("weist contactPersonId ab, statt es still zu übergehen (#3465)", async () => {
    const contactPersonId = await createContactPerson(actor, contactId, { name: "Erika Muster" });
    expect((await call(createToken, "POST", collection, newTemplate({ contactPersonId }))).status).toBe(400);
    const id = await create();
    expect((await call(editToken, "PATCH", path(id), { contactPersonId })).status).toBe(400);
    expect((await rechnungen.getRecurring(id))!.recurring.contactPersonId).toBeNull();
  });

  it("weist unbekannte Felder an Positionen ab, statt sie still zu übergehen", async () => {
    const id = await create();
    const [line] = newTemplate().lines;
    for (const [field, value] of [
      ["kost1Id", crypto.randomUUID()],
      ["kost2Id", null],
      ["foo", "bar"],
    ] as const) {
      const lines = [{ ...line, description: "Geändert", [field]: value }];
      const responses = [
        await call(createToken, "POST", collection, newTemplate({ name: `Mit ${field}`, lines })),
        await call(editToken, "PATCH", path(id), { lines }),
      ];
      expect(responses.map((response) => response.status)).toEqual([400, 400]);
      for (const response of responses) expect(JSON.stringify(await response.json())).toContain(field);
    }
    const { data } = await (await call(readToken, "GET", `${collection}?limit=200`)).json();
    expect(data.filter(({ name }: { name: string }) => name.startsWith("Mit "))).toEqual([]);
    expect((await (await call(readToken, "GET", path(id))).json()).lines[0]).toMatchObject({ description: "Service" });
  });

  it("nimmt gelesene Positionen beim PATCH unverändert wieder an", async () => {
    const id = await create();
    const { lines } = await (await call(readToken, "GET", path(id))).json();
    expect((await call(editToken, "PATCH", path(id), { lines })).status).toBe(200);
    expect((await (await call(readToken, "GET", path(id))).json()).lines).toEqual(lines);
  });

  it("weist laufzeit ab, statt sie still zu übergehen (#4050)", async () => {
    const laufzeit = { minTermEnd: "2027-04-30", renewalMonths: 12, noticePeriod: "P3M" };
    expect((await call(createToken, "POST", collection, newTemplate({ laufzeit }))).status).toBe(400);
    const id = await create();
    expect((await call(editToken, "PATCH", path(id), { laufzeit })).status).toBe(400);
    expect((await rechnungen.getRecurring(id))!.recurring.minTermEnd).toBeNull();
  });

  it("ersetzt Positionen, kann das Enddatum entfernen und prüft die Daten gemeinsam", async () => {
    const id = await create();
    await sql`update recurring_invoices set end_date = '2026-01-01' where id = ${id}`;
    expect((await call(editToken, "PATCH", path(id), { note: "Erledigt" })).status).toBe(200);
    expect((await call(editToken, "PATCH", path(id), { endDate: "2026-01-30" })).status).toBe(422);
    expect((await call(editToken, "PATCH", path(id), { lines: [] })).status).toBe(400);
    const lines = [{ description: "Neue Position", quantity: 1000, unit: "Stk.", unitPrice: 6000, taxRate: 1900 }];
    expect((await call(editToken, "PATCH", path(id), { endDate: null, lines })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring).toMatchObject({ endDate: null, note: "Erledigt", lines });
  });

  it("nimmt den Leistungszeitraum bis zum Rechnungsmonat an und liest ihn zurück (#2516)", async () => {
    const id = await create();
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "bis" })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring.servicePeriod).toBe("bis");
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ id, servicePeriod: "bis" });
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "danach" })).status).toBe(400);
  });

  it("nimmt den Zeitraum ab Rechnungsdatum an und liest ihn zurück (#4581)", async () => {
    const id = await create({ recurrence: "P1Y", nextDate: "2027-11-22", servicePeriod: "ab" });
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ id, servicePeriod: "ab", nextDate: "2027-11-22" });
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "laufend" })).status).toBe(200);
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "ab" })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring.servicePeriod).toBe("ab");
  });

  it("nimmt den Zeitraum bis zum Vortag an und liest ihn zurück (#4633)", async () => {
    const id = await create({ recurrence: "P1Y", nextDate: "2027-11-15", servicePeriod: "vortag" });
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ id, servicePeriod: "vortag", nextDate: "2027-11-15" });
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "laufend" })).status).toBe(200);
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "vortag" })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring.servicePeriod).toBe("vortag");
  });

  it("nimmt den folgenden Zeitraum an und liest ihn zurück", async () => {
    const id = await create({ nextDate: "2026-12-17", servicePeriod: "folgend" });
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ id, servicePeriod: "folgend", nextDate: "2026-12-17" });
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "laufend" })).status).toBe(200);
    expect((await call(editToken, "PATCH", path(id), { servicePeriod: "folgend" })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring.servicePeriod).toBe("folgend");
    // Am Ende des Kalenders passt der Folgemonat nicht mehr hinein
    expect((await call(editToken, "PATCH", path(id), { nextDate: "9999-12-17" })).status).toBe(422);
  });

  it("setzt beim Wechsel von Wochen auf Monate den Ankertag des bestehenden nächsten Termins", async () => {
    const id = await create();
    expect((await call(editToken, "PATCH", path(id), { recurrence: "P1W" })).status).toBe(200);
    await sql`update recurring_invoices set active = true where id = ${id}`;
    expect(await rechnungen.runDueRecurring("2026-01-31", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    await sql`update recurring_invoices set active = false where id = ${id}`;
    expect((await rechnungen.getRecurring(id))?.recurring.nextDate).toBe("2026-02-07");

    expect((await call(editToken, "PATCH", path(id), { recurrence: "P1M" })).status).toBe(200);
    expect((await rechnungen.getRecurring(id))?.recurring.anchorDay).toBe(7);
  });

  it("schützt aktive Vorlagen und verlangt ein eigenes Recht zum Ändern und Löschen", async () => {
    const id = await create();
    expect((await call(createToken, "PATCH", path(id), { name: "Neu" })).status).toBe(403);
    expect((await call(createToken, "DELETE", path(id))).status).toBe(403);
    expect((await call(editToken, "PATCH", path(id), { active: true })).status).toBe(400);
    expect((await call(editToken, "PATCH", path(id), { sendByMail: true })).status).toBe(400);
    await sql`update recurring_invoices set active = true where id = ${id}`;
    expect((await call(editToken, "PATCH", path(id), { name: "Neu" })).status).toBe(409);
    expect((await rechnungen.getRecurring(id))!.recurring).toMatchObject({ active: true, name: "Service" });
    expect((await call(editToken, "DELETE", path(id))).status).toBe(204);
    expect((await call(editToken, "DELETE", path(id))).status).toBe(404);
    expect((await call(editToken, "PATCH", path(id), { name: "Neu" })).status).toBe(404);
  });

  it("löscht keine Vorlage, aus der schon ein Rechnungsentwurf entstanden ist", async () => {
    const id = await create();
    await sql`update recurring_invoices set active = true where id = ${id}`;
    const run = await rechnungen.runDueRecurring("2026-01-31", kleinunternehmerStand);
    expect(run).toMatchObject({ created: 1, errors: [] });
    expect((await call(editToken, "DELETE", path(id))).status).toBe(409);
    expect((await rechnungen.getRecurring(id))?.invoices).toHaveLength(1);
  });

  it("liest Vorlagen mit Status aktiv, pausiert und beendet", async () => {
    const paused = await create();
    const active = await create();
    const ended = await create();
    await sql`update recurring_invoices set active = true where id = ${active}`;
    await sql`update recurring_invoices set next_date = '2026-03-31', end_date = '2026-02-28', last_run_at = '2026-02-28T05:00:00Z' where id = ${ended}`;

    const response = await call(readToken, "GET", path(active));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      id: active,
      name: "Service",
      status: "aktiv",
      contactId,
      customer: "Testkunde",
      recurrence: "P1M",
      nextDate: "2026-01-31",
      endDate: null,
      lastRunAt: null,
      priceMode: "brutto",
      intro: "Alter Kopftext",
      lines: [{ description: "Service", detail: "", itemNumber: "", quantity: 1000, unit: "Stk.", unitPrice: 5000, taxRate: 1900, hidePrice: false }],
      url: `http://localhost:3000${path(active)}`,
    });
    const statusOf = async (id: string) => (await (await call(readToken, "GET", path(id))).json()).status;
    expect(await statusOf(paused)).toBe("pausiert");
    expect(await statusOf(ended)).toBe("beendet");
    expect(await (await call(readToken, "GET", path(ended))).json()).toMatchObject({ lastRunAt: "2026-02-28T05:00:00.000Z" });

    const list = await (await call(readToken, "GET", `${collection}?contactId=${contactId}&status=beendet`)).json();
    expect(list).toMatchObject({ total: 1, data: [{ id: ended, status: "beendet" }] });
    const all = await (await call(readToken, "GET", `${collection}?contactId=${contactId}&limit=200`)).json();
    expect(all.data.map((r: { id: string }) => r.id)).toEqual(expect.arrayContaining([paused, active, ended]));
    expect((await call(readToken, "GET", path("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });

  it("nennt eine pausierte Vorlage mit Enddatum nach dem nächsten Termin pausiert, nicht beendet", async () => {
    const id = await create();
    await sql`update recurring_invoices set end_date = '2026-06-30' where id = ${id}`;
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ status: "pausiert", endDate: "2026-06-30" });
  });

  it("schreibt und liest die Textzeile einer Position, ein PATCH anderer Felder lässt sie stehen (#1210)", async () => {
    const base = newTemplate();
    const id = await create({ lines: [{ ...base.lines[0], textAfter: "Turnus {monat}" }] });
    const text = async () => (await (await call(readToken, "GET", path(id))).json()).lines[0].textAfter;
    expect(await text()).toBe("Turnus {monat}");
    expect((await call(editToken, "PATCH", path(id), { name: "Neuer Name" })).status).toBe(200);
    expect(await text()).toBe("Turnus {monat}");
  });

  it("schreibt und liest den Arbeitsanteil einer Position (#3620)", async () => {
    const arbeitsanteil = { kind: "prozent", value: 6000 };
    const id = await create({ lines: [{ ...newTemplate().lines[0], arbeitskosten: true, arbeitsanteil }] });
    expect((await (await call(readToken, "GET", path(id))).json()).lines[0]).toMatchObject({ arbeitskosten: true, arbeitsanteil });
  });

  it("lehnt einen Arbeitsanteil über dem Einzelpreis ab, beim Anlegen und beim Ändern (#3620, #1142)", async () => {
    const [position] = newTemplate().lines;
    const lines = [{ ...position, arbeitskosten: true, arbeitsanteil: { kind: "betrag", value: position!.unitPrice + 1 } }];
    const antworten = [await call(createToken, "POST", collection, newTemplate({ lines })), await call(editToken, "PATCH", path(await create()), { lines })];
    expect(antworten.map((antwort) => antwort.status)).toEqual([400, 400]);
  });

  it("liest Positionen älterer Vorlagen ohne die später eingeführten Felder", async () => {
    const id = await create();
    const legacy = [{ description: "Alt", quantity: 2000, unit: "Std.", unitPrice: 7000, taxRate: 700 }];
    await sql`update recurring_invoices set lines = ${JSON.stringify(legacy)}::jsonb where id = ${id}`;
    const response = await (await call(readToken, "GET", path(id))).json();
    expect(response.lines).toEqual([
      {
        ...legacy[0],
        detail: "",
        itemNumber: "",
        arbeitskosten: false,
        arbeitsanteil: null,
        heading: "",
        textAfter: "",
        subtotalAfter: false,
        hidePrice: false,
      },
    ]);
  });

  it("filtert auch mit UUIDs in Großbuchstaben", async () => {
    const id = await create();
    await sql`update recurring_invoices set active = true where id = ${id}`;
    expect(await rechnungen.runDueRecurring("2026-01-31", kleinunternehmerStand)).toMatchObject({ errors: [] });
    const [generated] = (await rechnungen.getRecurring(id))!.invoices;

    const vorlagen = await (await call(readToken, "GET", `${collection}?contactId=${contactId.toUpperCase()}&status=aktiv`)).json();
    expect(vorlagen.data.map((r: { id: string }) => r.id)).toContain(id);
    const invoices = await (await call(readToken, "GET", `/rechnungen?contactId=${contactId.toUpperCase()}&recurringId=${id.toUpperCase()}`)).json();
    expect(invoices).toMatchObject({ total: 1, data: [{ id: generated!.id }] });
  });

  it("verlangt zum Lesen das Recht rechnungen:lesen", async () => {
    const id = await create();
    expect((await call(editToken, "GET", path(id))).status).toBe(403);
    expect((await call(createToken, "GET", collection)).status).toBe(403);
  });

  it("nennt an der Rechnung die Vorlage und den Termin", async () => {
    const id = await create();
    await sql`update recurring_invoices set active = true where id = ${id}`;
    // Aktive Vorlagen aus den Tests davor laufen mit; gezählt wird nur die eigene
    expect(await rechnungen.runDueRecurring("2026-01-31", kleinunternehmerStand)).toMatchObject({ errors: [] });
    const [generated] = (await rechnungen.getRecurring(id))!.invoices;

    expect(await (await call(readToken, "GET", `/rechnungen/${generated!.id}`)).json()).toMatchObject({ recurringId: id, recurringDate: "2026-01-31" });
    const list = await (await call(readToken, "GET", `/rechnungen?recurringId=${id}`)).json();
    expect(list).toMatchObject({ total: 1, data: [{ id: generated!.id, recurringId: id, recurringDate: "2026-01-31" }] });

    const manual = await call(readToken, "POST", "/rechnungen", {
      contactId,
      lines: [{ description: "Einzeln", quantity: 1000, unit: "Stk.", unitPrice: 1000, taxRate: 1900 }],
    });
    expect(await manual.json()).toMatchObject({ recurringId: null, recurringDate: null });
  });

  it("findet eine zusammengefasste Rechnung unter jeder ihrer Vorlagen (#2462)", async () => {
    await sql`update recurring_invoices set active = false where active`;
    const erste = await create({ name: "A" });
    const weitere = await create({ name: "B" });
    await sql`update recurring_invoices set active = true where id in ${sql([erste, weitere])}`;
    expect(await rechnungen.runDueRecurring("2026-01-31", kleinunternehmerStand)).toMatchObject({ created: 1, errors: [] });
    for (const id of [erste, weitere.toUpperCase()]) {
      const list = await (await call(readToken, "GET", `/rechnungen?recurringId=${id}`)).json();
      expect(list).toMatchObject({ total: 1, data: [{ recurringId: erste }] });
    }
  });

  it("beendet eine Vorlage regulär, wenn mit ihrem Enddatum der Kalender endet", async () => {
    // Der Lauf bis 9999 soll nur die beiden Vorlagen dieses Falls bearbeiten.
    await sql`update recurring_invoices set active = false where active`;
    const id = await create({ recurrence: "P4M", nextDate: "9999-08-31", endDate: "9999-12-31", servicePeriod: "keiner", paymentTermDays: 0 });
    await sql`update recurring_invoices set active = true where id = ${id}`;
    const paused = await create({ recurrence: "P4M", nextDate: "9999-08-31", endDate: "9999-12-31", servicePeriod: "keiner", paymentTermDays: 30 });
    await sql`update recurring_invoices set active = true where id = ${paused}`;
    const result = await rechnungen.runDueRecurring("9999-12-31", kleinunternehmerStand);
    expect(await (await call(readToken, "GET", path(id))).json()).toMatchObject({ status: "beendet", nextDate: "9999-12-31", lastError: null });
    expect(await (await call(readToken, "GET", path(paused))).json()).toMatchObject({
      status: "pausiert",
      nextDate: "9999-12-31",
      lastError: expect.stringContaining("Fälligkeit außerhalb des darstellbaren Kalenders"),
    });
    expect(result).toMatchObject({ created: 3, errors: [expect.stringContaining("Fälligkeit außerhalb des darstellbaren Kalenders")] });
  });
});
