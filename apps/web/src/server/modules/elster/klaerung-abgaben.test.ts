import type { ElsterClient } from "@haben/elster";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { filingState } from "../../../lib/elster.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { EricGeprueftClient } from "../../test-eric.ts";
import { klaeren } from "../finanzamt/test-klaeren.ts";
import { beimSendenBeendet } from "./test-abbruch.ts";

/** Was beim Klären über die Nachricht hinausgeht (#2941): Tag des Sendens, Neustart nach der Antwort, Hinweis auf die EÜR */
describe.skipIf(!testDatabaseUrl)("Unklare Übermittlung klären: Abgaben (Postgres)", () => {
  let sql: postgres.Sql;
  let elster: typeof import("./index.ts");
  let finanzamt: typeof import("../finanzamt/index.ts");
  let annual: typeof import("../jahreserklaerung/annual.ts");
  let vat: typeof import("../umsatzsteuer/vat.ts");
  let bank: typeof import("../bank/index.ts");
  let dauerfrist: typeof import("../umsatzsteuer/dauerfrist.ts");
  const actor = "test-user";
  const TODAY = "2026-10-02";
  const optionen = { kind: "send" as const, pin: "1", herstellerId: "12345" };

  beforeAll(async () => {
    sql = await setupTestDb();
    elster = await import("./index.ts");
    finanzamt = await import("../finanzamt/index.ts");
    annual = await import("../jahreserklaerung/annual.ts");
    vat = await import("../umsatzsteuer/vat.ts");
    bank = await import("../bank/index.ts");
    dauerfrist = await import("../umsatzsteuer/dauerfrist.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await leeren(
      sql,
    )`truncate vat_extension_submissions, vat_extensions, allocations, bank_transactions, bank_imports, bank_accounts, elster_jobs, elster_messages, annual_submissions, vat_return_submissions, vat_returns, elster_certificates, journal_lines, journal_entries, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, steuernummer, bundesland, email, einkunftsart, taetigkeit)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', '198/113/10010', 'BY', 'max@example.com', 'selbstaendig', 'Softwareentwicklung')`;
    const { encrypt } = await import("../../crypto.ts");
    await sql`insert into elster_certificates (filename, ciphertext) values ('test.pfx', ${encrypt(new Uint8Array([7, 7]))})`;
  });

  const nachricht = (client: ElsterClient) =>
    finanzamt.sendMessage(actor, { topic: "nachricht", betreff: "Fristverlängerung", text: "Bitte um Verlängerung bis Ende Februar." }, client, optionen);

  /** Gesendet am 20.09., geklärt heute */
  async function geklaert(senden: (client: ElsterClient) => Promise<unknown>) {
    const { id } = await beimSendenBeendet(sql, senden);
    await sql`update elster_jobs set handed_over_at = '2026-09-20T10:00:00Z' where id = ${id}`;
    expect(await elster.auftragStand(id)).toMatchObject({ status: "unklar" });
    await klaeren(id, "angekommen");
    return id;
  }

  /** Eine Betriebseinnahme 2025, damit es etwas zu erklären gibt */
  const einnahme2025 = () =>
    sql.begin(async (tx) => {
      const [e] = await tx`insert into journal_entries (date, description, source_type, source_id, kontenrahmen)
        values ('2025-09-05', 'Einnahme', 'manuell', gen_random_uuid(), 'SKR03') returning id`;
      await tx`insert into journal_lines (entry_id, account, debit, credit) values (${e!.id}, '1200', 119000, 0), (${e!.id}, '8400', 0, 100000), (${e!.id}, '1776', 0, 19000)`;
      await tx`update journal_entries set locked_at = now() where id = ${e!.id}`;
    });

  it("Jahreserklärung: „Abgegeben am“ nennt den Tag des Sendens, nicht den der Klärung", async () => {
    await einnahme2025();
    await geklaert((c) => annual.submitAnnual(actor, "euer", 2025, c, { ...optionen, today: TODAY }));
    const { euer } = await annual.annualOverview(2025, TODAY);
    expect(euer.sent).not.toBeNull();
    expect(filingState({ sent: euer.sent } as never)).toMatchObject({ detail: "am 20.09.2026" });
  });

  it("Nachricht: der Verlauf nennt den Tag des Sendens", async () => {
    await geklaert(nachricht);
    const [zeile] = await sql`select created_at from elster_messages`;
    expect(new Date(zeile!.created_at)).toEqual(new Date("2026-09-20T10:00:00Z"));
  });

  it("Voranmeldung: Verlauf und Abgabetag stimmen überein", async () => {
    const draft = await vat.saveDraft(actor, { year: 2026, month: 8 }, { kz81: 100_000, kz86: 0, kz66: 0 });
    await geklaert((c) => vat.submitReturn(actor, draft.id, c, optionen));
    const [zeile] = await sql`select r.sent_at, s.created_at from vat_returns r join vat_return_submissions s on s.vat_return_id = r.id`;
    expect(new Date(zeile!.sent_at)).toEqual(new Date("2026-09-20T10:00:00Z"));
    expect(new Date(zeile!.created_at)).toEqual(new Date(zeile!.sent_at));
  });

  it("nach der Antwort von ERiC trägt der noch laufende Auftrag schon sein Ergebnis, damit ein Neustart ihn nicht unklar macht", async () => {
    const fake = new EricGeprueftClient();
    const client: ElsterClient = { validate: fake.validate.bind(fake), send: fake.send.bind(fake), fetchPostfach: fake.fetchPostfach.bind(fake) };
    let nachDerAntwort: Record<string, unknown> | undefined;
    const { auftrag } = await elster.starteAuftrag({
      schluessel: "klaerung.antwort",
      vorgang: "send",
      actor,
      arbeit: async () => {
        const result = await nachricht(client);
        [nachDerAntwort] = await sql`select status, result, ciphertext from elster_jobs where lock_key = ${elster.SPERRE.nachricht("nachricht")}`;
        return result;
      },
    });
    while ((await elster.auftragStand(auftrag)).status === "laeuft") await new Promise((resolve) => setTimeout(resolve, 10));
    expect(nachDerAntwort).toMatchObject({ status: "running", result: { ok: true }, ciphertext: null });
  });

  it("Dauerfristverlängerung: „angekommen“ nennt die schon übermittelte EÜR, die sich dadurch ändert", async () => {
    // Vorauszahlung Dezember 2026, bezahlt am 08.01.2027: Mit der Verlängerung gehört sie nicht mehr in die EÜR 2026 (#652)
    await sql`update company set versteuerung = 'ist', kontenrahmen = 'SKR03'`;
    const bytes = new TextEncoder().encode(
      `"Girokonto";"DE89370400440532013000"\n\n` +
        `"Buchungsdatum";"Wertstellung";"Status";"Zahlungspflichtige*r";"Zahlungsempfänger*in";"Verwendungszweck";"Umsatztyp";"IBAN";"Betrag (€)";"Gläubiger-ID";"Mandatsreferenz";"Kundenreferenz"\n` +
        `"08.01.27";"08.01.27";"Gebucht";"Testfirma";"Finanzamt";"USt 12/2026";"Überweisung";"DE02100100100006820101";"-190,00";"";"";""\n`,
    );
    await bank.importStatement(actor, { bytes, filename: "konto.csv" }, null);
    const [t] = await sql`select id from bank_transactions`;
    const [v] = await sql`insert into vat_returns (year, month, kz83, status, source, sent_at, locked_at)
      values (2026, 12, 19000, 'sent', 'manuell', now(), now()) returning id`;
    await bank.allocate(actor, { kind: "ustva", transactionId: t!.id, vatReturnId: v!.id, amount: -19_000 });
    await sql`insert into annual_submissions (form, year, kind, ok, code, message, figures, request_xml, response_xml, server_response_xml)
      values ('euer', 2026, 'send', true, 0, 'ok', '{}'::jsonb, '', '', '')`;
    const { id } = await beimSendenBeendet(sql, (c) =>
      dauerfrist.submitDauerfrist(actor, c, { ...optionen, year: 2026, sondervorauszahlung: 400_000, berichtigt: false }),
    );
    await elster.auftragStand(id);
    expect(await klaeren(id, "angekommen")).toContain("EÜR 2026");
  });
});
