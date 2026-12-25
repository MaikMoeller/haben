import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/**
 * Kostenstellen des Markenprofils (#245) über die REST-API, die selbst keine kennt: Der Entwurf bekommt sie mit dem Kunden,
 * neue Positionen auch, eine Anzahlung keine, eine Ersatzrechnung die der ersetzten, und nur eine eigene Zuordnung aus Haben
 * sperrt `lines`
 */
describe.skipIf(!testDatabaseUrl)("API: Kostenstellen des Markenprofils (#245)", () => {
  let api: typeof import("./index.ts");
  let mcp: typeof import("../mcp/index.ts");
  let schemas: typeof import("./contacts-schemas.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  let rechnungen: typeof import("../rechnungen/index.ts");
  let sql: postgres.Sql;
  const actor = "test-user";
  let token: string;
  let studio: string;
  let studioKunde: string;
  let firmenKunde: string;
  let kostStudio: string;
  let kostProjekt: string;
  let teamStudio: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    api = await import("./index.ts");
    mcp = await import("../mcp/index.ts");
    schemas = await import("./contacts-schemas.ts");
    stammdaten = await import("../stammdaten/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
    rechnungen = await import("../rechnungen/index.ts");
  }, 30_000);
  afterAll(async () => {
    await sql?.end();
  });
  const profil = (defaultKost1Id: string | null, defaultKost2Id: string | null) => ({
    name: "Studio",
    brand: "",
    email: "",
    phone: "",
    website: "",
    bankverbindungId: null,
    defaultKost1Id,
    defaultKost2Id,
  });
  beforeEach(async () => {
    await leeren(sql)`truncate mcp_calls, mcp_tokens, journal_lines, journal_entries, invoice_lines, invoice_taxes, invoices,
      invoice_number_counters, contact_versions, contacts, recurring_invoices, letterhead_profiles, cost_centers, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'DE123456789', 'BY',
              'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    kostStudio = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "STUDIO", name: "Marke Studio" });
    kostProjekt = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    teamStudio = await kostenstellen.createCostCenter(actor, { dimension: "kost2", code: "TEAM_S", name: "Team Studio" });
    studio = await stammdaten.markenprofilAnlegen(actor, profil(kostStudio, teamStudio));
    const anschrift = { ...schemas.CONTACT_DEFAULTS, strasse: "Hafenstraße 5", plz: "20457", ort: "Hamburg", land: "DE" };
    studioKunde = (await stammdaten.createContact(actor, { ...anschrift, name: "Kunde Studio GmbH", letterheadProfileId: studio })).id;
    firmenKunde = (await stammdaten.createContact(actor, { ...anschrift, name: "Kunde Firma GmbH" })).id;
    await mcp.setMcpEnabled(actor, true);
    token = (await mcp.createMcpToken({ name: "Shop", days: 30, scopes: ["rechnungen:entwuerfe", "rechnungen:vorlagen-bearbeiten"] }, new Date(), actor)).token;
  });

  async function senden(method: "POST" | "PATCH", pfad: string, body: Record<string, unknown>) {
    const response = await api.handleApiRequest(
      new Request(`http://localhost:3000/api/v1/${pfad}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }),
    );
    return { status: response.status, json: JSON.parse(await response.text()) as { id: string; error?: { message: string } } };
  }

  const line = { description: "Leistung", quantity: 1000, unit: "Psch.", unitPrice: 100_000, taxRate: 1900 };
  /** KOST1 und KOST2: Vorgabe des Entwurfs und Zuordnung je Position */
  const stand = async (id: string) => ({
    vorgabe: (await sql`select default_kost1_id, default_kost2_id from invoices where id = ${id}`.values())[0],
    positionen: [...(await sql`select kost1_id, kost2_id from invoice_lines where invoice_id = ${id} order by position`.values())],
  });
  const OHNE = [null, null];
  async function entwurf(contactId: string, extra: Record<string, unknown> = {}) {
    const { status, json } = await senden("POST", "rechnungen", { contactId, lines: [line], ...extra });
    expect([status, json.error?.message]).toEqual([201, undefined]);
    return json.id;
  }
  const festschreiben = (id: string) => rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
  /** Festgeschrieben und storniert, wie vor jedem Rechnungsaustausch */
  async function storniert(extra: Record<string, unknown> = {}, vorher: (id: string) => Promise<unknown> = async () => {}) {
    const id = await entwurf(studioKunde, { issueDate: "2026-09-01", ...extra });
    await vorher(id);
    await festschreiben(id);
    await rechnungen.cancelInvoice(actor, id, "2026-09-02");
    return id;
  }

  it("Anlegen, neue Positionen und ein anderer Kunde: Die Kostenstellen folgen dem Markenprofil", async () => {
    const STUDIO = [kostStudio, teamStudio];
    const id = await entwurf(studioKunde);
    expect(await stand(id)).toEqual({ vorgabe: STUDIO, positionen: [STUDIO] });
    expect((await senden("PATCH", `rechnungen/${id}`, { lines: [line, line] })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: STUDIO, positionen: [STUDIO, STUDIO] });
    expect((await senden("PATCH", `rechnungen/${id}`, { contactId: firmenKunde })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: OHNE, positionen: [OHNE, OHNE] });
    expect((await senden("PATCH", `rechnungen/${id}`, { contactId: studioKunde, lines: [line] })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: STUDIO, positionen: [STUDIO] });
  });

  it("wird der Entwurf zur Abschlagsrechnung, entfallen sie; als Schlussrechnung oder Rechnung kommen sie wieder", async () => {
    const STUDIO = [kostStudio, teamStudio];
    const id = await entwurf(studioKunde);
    for (const [art, erwartet] of [
      [{ variant: "abschlag" }, OHNE],
      [{ variant: "schluss", deducts: [] }, STUDIO],
      [{ variant: "abschlag" }, OHNE],
      [{ variant: null }, STUDIO],
    ] as const) {
      const { status, json } = await senden("PATCH", `rechnungen/${id}`, art);
      expect([status, json.error?.message]).toEqual([200, undefined]);
      expect(await stand(id)).toEqual({ vorgabe: erwartet, positionen: [erwartet] });
    }
  });

  it("eine in Haben gewählte Zuordnung bleibt beim Kundenwechsel und sperrt lines", async () => {
    const id = await entwurf(studioKunde);
    await sql`update invoice_lines set kost1_id = ${kostProjekt} where invoice_id = ${id}`;
    const { status, json } = await senden("PATCH", `rechnungen/${id}`, { lines: [line] });
    expect([status, json.error?.message]).toEqual([422, expect.stringContaining("überträgt keine Kostenstellen")]);
    expect((await senden("PATCH", `rechnungen/${id}`, { contactId: firmenKunde })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: OHNE, positionen: [[kostProjekt, null]] });
  });

  it("eine inzwischen archivierte Kostenstelle geht nicht verloren: Neue Positionen bekämen keine, deshalb sperrt sie lines", async () => {
    const id = await entwurf(studioKunde);
    await sql`update cost_centers set archived_at = now() where id = ${teamStudio}`;
    expect((await senden("PATCH", `rechnungen/${id}`, { lines: [line] })).status).toBe(422);
    expect(await stand(id)).toEqual({ vorgabe: [kostStudio, teamStudio], positionen: [[kostStudio, teamStudio]] });
  });

  it("wird sie archiviert, während die API die Positionen ersetzt, bleibt die Zuordnung ebenso erhalten", async () => {
    const id = await entwurf(studioKunde);
    const patch = await sql.begin(async (tx) => {
      await tx`update cost_centers set archived_at = now() where id = ${teamStudio}`;
      const [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
      const laeuft = senden("PATCH", `rechnungen/${id}`, { lines: [line] });
      await expect.poll(async () => (await sql`select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`).length).toBe(1);
      return { laeuft };
    });
    expect((await patch.laeuft).status).toBe(422);
    expect(await stand(id)).toEqual({ vorgabe: [kostStudio, teamStudio], positionen: [[kostStudio, teamStudio]] });
  });

  it("beim Kundenwechsel weicht auch eine inzwischen archivierte Kostenstelle der bisherigen Marke", async () => {
    const id = await entwurf(studioKunde);
    await kostenstellen.setCostCenterArchived(actor, kostStudio, true);
    expect((await senden("PATCH", `rechnungen/${id}`, { note: "Danke" })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: [kostStudio, teamStudio], positionen: [[kostStudio, teamStudio]] });
    expect((await senden("PATCH", `rechnungen/${id}`, { contactId: firmenKunde })).status).toBe(200);
    expect(await stand(id)).toEqual({ vorgabe: OHNE, positionen: [OHNE] });
  });

  it("eine Ersatzrechnung trägt die Kostenstellen der ersetzten je Position, auch archivierte, und lässt sich festschreiben", async () => {
    const original = await storniert(
      { lines: [line, line] },
      (id) => sql`update invoice_lines set kost1_id = ${kostProjekt}, kost2_id = null where invoice_id = ${id} and position = 2`,
    );
    await stammdaten.markenprofilAendern(actor, studio, profil(null, null));
    await kostenstellen.setCostCenterArchived(actor, kostProjekt, true);
    const wieOriginal = {
      vorgabe: [kostStudio, teamStudio],
      positionen: [
        [kostStudio, teamStudio],
        [kostProjekt, null],
      ],
    };
    const ersatz = await entwurf(studioKunde, { issueDate: "2026-09-03", lines: [line, line], replacesInvoiceId: original });
    expect(await stand(ersatz)).toEqual(wieOriginal);
    expect((await senden("PATCH", `rechnungen/${ersatz}`, { lines: [{ ...line, description: "Beratung" }, line] })).status).toBe(200);
    expect(await stand(ersatz)).toEqual(wieOriginal);
    expect((await festschreiben(ersatz)).status).toBe("final");
  });

  it("wird ein Entwurf nachträglich zur Ersatzrechnung, bekommt er die der ersetzten statt der heutigen des Profils", async () => {
    await stammdaten.markenprofilAendern(actor, studio, profil(null, null));
    const original = await storniert();
    await stammdaten.markenprofilAendern(actor, studio, profil(kostStudio, teamStudio));
    const ersatz = await entwurf(studioKunde, { issueDate: "2026-09-03" });
    expect((await senden("PATCH", `rechnungen/${ersatz}`, { replacesInvoiceId: original })).status).toBe(200);
    expect(await stand(ersatz)).toEqual({ vorgabe: OHNE, positionen: [OHNE] });
    expect((await festschreiben(ersatz)).status).toBe("final");
  });

  it("eine Ersatzrechnung nimmt beim Verknüpfen auch eine archivierte an und wechselt mit dem Bezug auf eine andere Rechnung", async () => {
    const amProjekt = await storniert({}, (id) => sql`update invoice_lines set kost1_id = ${kostProjekt}, kost2_id = null where invoice_id = ${id}`);
    const amStudio = await storniert();
    await kostenstellen.setCostCenterArchived(actor, kostProjekt, true);
    const ersatz = await entwurf(studioKunde, { issueDate: "2026-09-03", replacesInvoiceId: amStudio });
    expect((await senden("PATCH", `rechnungen/${ersatz}`, { replacesInvoiceId: amProjekt })).status).toBe(200);
    expect((await stand(ersatz)).positionen).toEqual([[kostProjekt, null]]);
    expect((await festschreiben(ersatz)).status).toBe("final");
  });

  it("entfernt die API den Bezug wieder, gelten die des Markenprofils statt der fremden, auch mit lines im selben Aufruf", async () => {
    const STUDIO = [kostStudio, teamStudio];
    const fremde = await storniert({}, (id) => sql`update invoice_lines set kost1_id = ${kostProjekt}, kost2_id = null where invoice_id = ${id}`);
    await kostenstellen.setCostCenterArchived(actor, kostProjekt, true);
    const id = await entwurf(studioKunde, { issueDate: "2026-09-03" });
    for (const ohneBezug of [{ replacesInvoiceId: null }, { replacesInvoiceId: null, lines: [line, line] }]) {
      expect((await senden("PATCH", `rechnungen/${id}`, { replacesInvoiceId: fremde })).status).toBe(200);
      expect((await stand(id)).positionen).toEqual([[kostProjekt, null]]);
      expect((await senden("PATCH", `rechnungen/${id}`, ohneBezug)).status).toBe(200);
      expect(await stand(id)).toEqual({ vorgabe: STUDIO, positionen: (ohneBezug.lines ?? [line]).map(() => STUDIO) });
    }
  });

  it("eine zusätzliche Position der Ersatzrechnung bekommt die Kostenstellen der ersten", async () => {
    const original = await storniert({}, (id) => sql`update invoice_lines set kost1_id = ${kostProjekt} where invoice_id = ${id}`);
    const lines = [60_000, 40_000].map((unitPrice) => ({ ...line, unitPrice }));
    const ersatz = await entwurf(studioKunde, { issueDate: "2026-09-03", replacesInvoiceId: original, lines });
    expect((await stand(ersatz)).positionen).toEqual(lines.map(() => [kostProjekt, teamStudio]));
    expect((await festschreiben(ersatz)).status).toBe("final");
  });

  it("der Abzug einer Schlussrechnung trägt keine und sperrt lines nicht", async () => {
    const anzahlung = await entwurf(studioKunde, { issueDate: "2026-09-01", variant: "abschlag", lines: [{ ...line, unitPrice: 30_000 }] });
    await festschreiben(anzahlung);
    const schluss = await entwurf(studioKunde, { issueDate: "2026-09-05", serviceFrom: "2026-09-05", variant: "schluss", deducts: [anzahlung] });
    expect((await senden("PATCH", `rechnungen/${schluss}`, { lines: [{ ...line, description: "Beratung" }] })).status).toBe(200);
    expect((await stand(schluss)).positionen).toEqual([[kostStudio, teamStudio], OHNE]);
  });

  it("„Ohne Kostenstelle“ an einer Vorlage sperrt lines wie eine gewählte: Der nächste Lauf nähme sonst die der Marke", async () => {
    const vorlage = (lines: Parameters<typeof rechnungen.createRecurring>[1]["lines"]) =>
      rechnungen.createRecurring(actor, {
        name: "Wartung",
        active: false,
        contactId: studioKunde,
        format: "zugferd",
        paymentTermDays: 14,
        note: "",
        taxTreatment: "regulaer",
        exemptionReason: "",
        lines,
        recurrence: "P1M",
        nextDate: "2026-09-30",
        endDate: null,
        servicePeriod: "laufend",
        mode: "entwurf",
      });
    const position = { ...line, unit: "Psch." as const, taxRate: 1900 as const };
    for (const [wahl, status] of [
      [{ kost1Id: null }, 422],
      [{ kost2Id: null }, 422],
      [{}, 200],
    ] as const) {
      const { id } = await vorlage([{ ...position, ...wahl }]);
      expect((await senden("PATCH", `rechnungen/wiederkehrend/${id}`, { lines: [line] })).status).toBe(status);
    }
  });
});
