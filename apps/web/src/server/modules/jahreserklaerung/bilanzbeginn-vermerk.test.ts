import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
describe.skipIf(!testDatabaseUrl)("Jahresgrenze beim Wechsel (#418)", () => {
  let sql: postgres.Sql;
  let jahresabgabe: typeof import("./vermerk.ts");
  let bilanz: typeof import("../gewinnermittlung/index.ts");
  let annual: typeof import("./annual.ts");
  const heute = "2028-03-01";
  beforeAll(async () => {
    sql = await setupTestDb();
    jahresabgabe = await import("./vermerk.ts");
    bilanz = await import("../gewinnermittlung/index.ts");
    annual = await import("./annual.ts");
  }, 60000);
  afterAll(async () => {
    await sql?.end();
  });
  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate accounting_transitions,year_closings,annual_submissions,bank_accounts,assets,cash_entries,journal_lines,journal_entries,company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
              einkunftsart, taetigkeit, rechtsform)
       values (1, 'Musterbetrieb', 'Hafenstraße 5', '20457', 'Hamburg', 'buchhaltung@example.com', '+49 40 1', '22/113/10010',
              'DE123456789', 'HH', 'DE89370400440532013000', 'ist', 'SKR03', 'selbstaendig', 'Softwareentwicklung', 'einzelunternehmen')`;
  });
  async function vermerk(jahr: number) {
    const { vermerkeJahresabgabe } = jahresabgabe;
    return vermerkeJahresabgabe(
      "test",
      "euer",
      jahr,
      {
        filedOn: `${jahr + 1}-01-20`,
        transferTicket: `ABC12345${jahr}`,
        amount: 12345,
        note: "Anlage EÜR außerhalb von Haben mit WISO abgegeben.",
        abweichungBestaetigt: true,
      },
      heute,
    );
  }
  async function eroeffnen(kind: "direkt" | "wechsel", year = 2026) {
    const { bilanzEntwurf, bilanzFestschreiben } = bilanz;
    const e = await bilanzEntwurf({ year, kind }, heute);
    return bilanzFestschreiben("test", { year, kind, stand: e.stand, balances: [{ account: "1200", saldo: 50000 }], corrections: [], bestaetigt: true }, heute);
  }

  it("sperrt die EÜR erst ab dem Bilanzjahr und lässt die Umsatzsteuerprüfung zu", async () => {
    await vermerk(2025);
    await eroeffnen("wechsel");
    const { checkAnnual, annualOverview } = annual;
    expect((await annualOverview(2025, heute)).gewinnermittlung).toBe("euer");
    expect((await annualOverview(2026, heute)).gewinnermittlung).toBe("bilanz");
    await expect(checkAnnual("euer", 2025, heute)).rejects.toThrow(/Keine Betriebseinnahmen/);
    await expect(checkAnnual("euer", 2026, heute)).rejects.toThrow(/Im Bilanzjahr gibt es keine Anlage EÜR/);
    await expect(checkAnnual("ust", 2026, heute)).rejects.not.toThrow(/Bilanzjahr/);
  });
  it("verweist beim EÜR-Vermerk im Bilanzjahr eines Einzelunternehmens nicht auf Körperschaftsteuer", async () => {
    await vermerk(2025);
    await eroeffnen("wechsel");
    await expect(vermerk(2026)).rejects.toThrow("Im Bilanzjahr gibt es keine Anlage EÜR.");
  });
  it.each([
    ["wechsel", 2026, "vermerk"],
    ["direkt", 2026, "vermerk"],
    ["direkt", 2025, "vermerk"],
    ["wechsel", 2027, "vermerk"],
    ["wechsel", 2026, "send"],
    ["direkt", 2026, "send"],
    ["direkt", 2025, "send"],
    ["wechsel", 2027, "send"],
  ] as const)("%s ab 2026 darf die bereits vermerkte EÜR für %i (%s) nicht nachträglich als Bilanzjahr einordnen", async (kind, jahr, art) => {
    if (kind === "wechsel") await vermerk(2025);
    if (art === "vermerk") await vermerk(jahr);
    else await sendung(jahr);
    const entwurf = await bilanz.bilanzEntwurf({ year: 2026, kind }, heute);
    expect(entwurf.hindernisse.join(" ")).toContain("bereits eine erfolgreiche EÜR-Abgabe");
    const { annualOverview } = annual;
    const vorher = await annualOverview(jahr, heute);
    if (art === "vermerk") expect(vorher.euer.submitted?.amount).toBe(12_345);
    else expect(vorher.euer.sent?.ok).toBe(true);
    expect(vorher.gewinnermittlung).toBe("euer");
    await expect(eroeffnen(kind)).rejects.toThrow("bereits eine erfolgreiche EÜR-Abgabe");
    const nachher = await annualOverview(jahr, heute);
    if (art === "vermerk") expect(nachher.euer.submitted?.amount).toBe(12_345);
    else expect(nachher.euer.sent?.ok).toBe(true);
    const [abgabe] = await sql`select figures, ok from annual_submissions where form='euer' and year=${jahr} and kind=${art}`;
    expect(abgabe).toMatchObject({ figures: { amount: 12345 }, ok: true });
    expect.soft(nachher.gewinnermittlung).toBe("euer");
    expect(await sql`select year, kind from accounting_transitions`).toEqual([]);
  });
  // Erfolgreiche ERiC-Antworten werden als unveränderliche Abgabe gespeichert; kein nativer ERiC-Lauf.
  async function sendung(jahr: number, ok = true, art = "send", form = "euer") {
    await sql`insert into annual_submissions
      (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml)
      values (${form}, ${jahr}, ${art}, ${ok}, 0, 'Testantwort', '{"amount":12345}', '', '', '')`;
  }
  it.each(["wechsel", "direkt"] as const)("%s prüft einen nach dem Entwurf hinzugekommenen Vermerk erneut", async (kind) => {
    if (kind === "wechsel") await vermerk(2025);
    const entwurf = await bilanz.bilanzEntwurf({ year: 2026, kind }, heute);
    expect(entwurf.hindernisse).toEqual([]);
    await vermerk(2026);
    await expect(
      bilanz.bilanzFestschreiben(
        "test",
        {
          year: 2026,
          kind,
          stand: entwurf.stand,
          balances: [],
          corrections: [],
          bestaetigt: true,
        },
        heute,
      ),
    ).rejects.toThrow("Der Stand hat sich seit dem Entwurf geändert");
    expect(await sql`select year from accounting_transitions`).toEqual([]);
  });
  it.each(["wechsel", "direkt"] as const)("%s wird nicht durch Fehlversuche, Prüfungen oder Umsatzsteuer gesperrt", async (kind) => {
    if (kind === "wechsel") await vermerk(2025);
    await sendung(2026, false);
    await sendung(2026, true, "check");
    await sendung(2026, true, "send", "ust");
    expect((await bilanz.bilanzEntwurf({ year: 2026, kind }, heute)).hindernisse).toEqual([]);
    await eroeffnen(kind);
    expect((await annual.annualOverview(2026, heute)).gewinnermittlung).toBe("bilanz");
  });
});
