import { advanceReportingPosting } from "@haben/core";
import { parseDatevBuchungsstapel } from "@haben/import";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "./test-umsatz-stand.ts";

/* Protokoll der DATEV-Exporte und was danach in ihre Zeiträume gebucht wurde (#4056) */
describe.skipIf(!testDatabaseUrl)("Stand nach dem DATEV-Export (Postgres)", () => {
  let sql: postgres.Sql;
  let datev: typeof import("./datev-export.ts");
  let stand: typeof import("./datev-stand.ts");
  let ledger: typeof import("../buchhaltung/ledger.ts");
  let actorDb: typeof import("../../db/actor.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");
  const inhaber = { id: "test-user", role: "inhaber", festhalten: true } as const;
  const konten = { SKR03: { aufwand: "4900", geld: "1200" }, SKR04: { aufwand: "6300", geld: "1800" } } as const;

  beforeAll(async () => {
    sql = await setupTestDb();
    datev = await import("./datev-export.ts");
    stand = await import("./datev-stand.ts");
    ledger = await import("../buchhaltung/ledger.ts");
    actorDb = await import("../../db/actor.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  async function firma(kontenrahmen: "SKR03" | "SKR04", versteuerung: "ist" | "soll") {
    await leeren(sql)`truncate datev_exports, journal_lines, journal_entries, datev_personenkonten, invoice_lines, invoices, invoice_number_counters,
      contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, iban, kontenrahmen, versteuerung, datev_berater_nr,
        datev_mandant_nr)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '198/113/10010', 'BY', 'DE89370400440532013000', ${kontenrahmen}, ${versteuerung}, '29098', '55003')`;
    await sql`insert into "user" (id, name, email, role) values ('test-user', 'Max Mustermann', 'max@example.com', 'inhaber') on conflict do nothing`;
  }

  beforeEach(() => firma("SKR03", "ist"));

  async function buche(date: string, betrag: number, rahmen: keyof typeof konten = "SKR03", reversesId?: string): Promise<string> {
    const { aufwand, geld } = konten[rahmen];
    const [soll, haben] = reversesId ? [geld, aufwand] : [aufwand, geld];
    return actorDb.withActor(inhaber.id, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date,
        description: reversesId ? `Storno ${date}` : `Aufwand ${date}`,
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        reversesId,
        lines: [
          { account: soll, debit: betrag, credit: 0, taxCode: null },
          { account: haben, debit: 0, credit: betrag, taxCode: null },
        ],
      }),
    );
  }

  const exportiere = (zeitraum?: string) => datev.datevExport(2026, new Date("2026-02-05T13:03:00Z"), inhaber, zeitraum);

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: nennt spätere Buchung und Storno im exportierten Zeitraum, der Stapel bleibt gleich", async (rahmen, versteuerung) => {
    await firma(rahmen, versteuerung);
    const erste = await buche("2026-01-10", 10_000, rahmen);
    expect(await stand.datevExportStand(2026, "m1")).toBeNull();

    // Ohne und mit Protokoll derselbe Stapel, Byte für Byte
    const ohne = await datev.datevExport(2026, new Date("2026-02-05T13:03:00Z"), undefined, "m1");
    expect(await stand.datevExportStand(2026, "m1")).toBeNull();
    const mit = await exportiere("m1");
    expect(Buffer.from(mit.bytes).equals(Buffer.from(ohne.bytes))).toBe(true);
    expect(parseDatevBuchungsstapel(mit.bytes).bookings).toHaveLength(1);

    const direkt = await stand.datevExportStand(2026, "m1");
    expect(direkt).toMatchObject({ von: "2026-01-01", bis: "2026-01-31", ganz: true, person: "Max Mustermann", neu: 0, stornos: 0, buchungen: [] });
    expect(direkt!.am).toBeInstanceOf(Date);

    const spaeter = await buche("2026-01-31", 2_500, rahmen);
    const storno = await buche("2026-01-20", 10_000, rahmen, erste);
    await buche("2026-02-01", 7_700, rahmen);
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({
      neu: 1,
      stornos: 1,
      buchungen: [
        { id: spaeter, date: "2026-01-31", description: "Aufwand 2026-01-31", betrag: 2_500 },
        { id: storno, date: "2026-01-20", description: "Storno 2026-01-20", betrag: 10_000 },
      ],
    });

    // Der nächste Export enthält beides
    await exportiere("m1");
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ neu: 0, stornos: 0, buchungen: [] });
  });

  it("zählt ein Storno in dem Zeitraum, in dem es gebucht ist", async () => {
    const januar = await buche("2026-01-10", 10_000);
    await exportiere("m1");
    await exportiere("m2");
    await buche("2026-02-03", 10_000, "SKR03", januar);
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ neu: 0, stornos: 0 });
    expect(await stand.datevExportStand(2026, "m2")).toMatchObject({ neu: 0, stornos: 1 });
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: eine stornierte Rechnung zählt als Storno, die Stornorechnung hat keine Gegenbuchung", async (rahmen, versteuerung) => {
    await firma(rahmen, versteuerung);
    const kunde = await contacts.createContact(inhaber.id, {
      kundennummer: "",
      name: "Musterpartner GmbH",
      strasse: "Hafenstraße 5",
      plz: "20457",
      ort: "Hamburg",
      land: "DE",
      email: "",
      ustId: "",
      iban: "",
      leitwegId: "",
      defaultFormat: null,
    });
    const entwurf = await invoices.createDraft(inhaber.id, {
      contactId: kunde.id,
      issueDate: "2026-01-12",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std.", unitPrice: 100_00, taxRate: 1900 }],
    });
    const rechnung = await invoices.finalizeInvoice(inhaber.id, entwurf.id, kleinunternehmerStand);
    await exportiere("m1");
    const storno = await invoices.cancelInvoice(inhaber.id, rechnung.id, "2026-01-28");
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({
      neu: 0,
      stornos: 1,
      buchungen: [{ date: "2026-01-28", description: `Stornorechnung ${storno.number} · Musterpartner GmbH`, betrag: 119_00 }],
    });
  });

  it.each([
    ["SKR03", "ist"],
    ["SKR04", "soll"],
  ] as const)("%s, %s: eine reine Meldebuchung ohne Betrag zählt nicht, der Stapel enthält sie auch nicht", async (rahmen, versteuerung) => {
    await firma(rahmen, versteuerung);
    await buche("2026-01-10", 10_000, rahmen);
    const vorher = await exportiere("m1");
    // Bemessungsgrundlage einer EU-Lieferung für die Voranmeldung (Kz 41), ohne Soll und Haben
    await actorDb.withActor(inhaber.id, async (tx) =>
      ledger.post(tx, await ledger.openBooks(tx), {
        date: "2026-01-20",
        description: "Meldung Anzahlung 2026-001",
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: advanceReportingPosting([{ rate: 0, base: 300_00, tax: 0 }], rahmen, "ig_lieferung"),
      }),
    );
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ neu: 0, stornos: 0, buchungen: [] });
    const nachher = await datev.datevExport(2026, new Date("2026-02-05T13:03:00Z"), undefined, "m1");
    expect(Buffer.from(nachher.bytes).equals(Buffer.from(vorher.bytes))).toBe(true);
  });

  it("nimmt für den Monat auch den Export des Quartals oder Jahres", async () => {
    await buche("2026-01-10", 10_000);
    await exportiere();
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ von: "2026-01-01", bis: "2026-12-31", ganz: true, neu: 0 });
    await buche("2026-01-11", 500);
    await exportiere("q1");
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ von: "2026-01-01", bis: "2026-03-31", neu: 0 });
  });

  it("nennt für das Jahr nur, was in schon exportierte Monate gebucht wurde", async () => {
    await buche("2026-01-10", 10_000);
    await exportiere("m1");
    const nachtrag = await buche("2026-01-12", 300);
    await buche("2026-02-10", 400);
    await exportiere("m2");
    await buche("2026-03-10", 500);
    // Der Nachtrag im Januar kam vor dem Export des Februars und fehlt der Steuerberatung trotzdem
    expect(await stand.datevExportStand(2026)).toMatchObject({
      von: "2026-02-01",
      bis: "2026-02-28",
      ganz: false,
      neu: 1,
      stornos: 0,
      buchungen: [{ id: nachtrag }],
    });
    expect(await stand.datevExportStand(2026, "m3")).toBeNull();
    expect(await stand.datevExportStand(2025)).toBeNull();
  });

  it("vergleicht ein abweichendes Wirtschaftsjahr und seine Monate mit denselben Grenzen wie der Stapel", async () => {
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await tx`update company set wirtschaftsjahr_beginn = 7`;
    });
    // Wirtschaftsjahr 2026: Juli 2025 bis Juni 2026
    await exportiere();
    const letzterTag = await buche("2026-06-30", 100);
    await buche("2026-07-01", 200);
    const jahr = { von: "2025-07-01", bis: "2026-06-30", neu: 1, buchungen: [{ id: letzterTag }] };
    expect(await stand.datevExportStand(2026)).toMatchObject({ ...jahr, ganz: true });
    expect(await stand.datevExportStand(2026, "m6")).toMatchObject({ ...jahr, ganz: true });
    expect(await stand.datevExportStand(2026, "m7")).toMatchObject({ ...jahr, neu: 0, buchungen: [] });
  });

  it("nennt nach einem leeren Export jede Buchung im Zeitraum", async () => {
    await exportiere("m1");
    expect(await sql`select last_entry_id from datev_exports`).toEqual([{ last_entry_id: null }]);
    await buche("2026-01-10", 10_000);
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ neu: 1, stornos: 0 });
  });

  it("zählt alle, listet aber höchstens die 100 neuesten", async () => {
    await exportiere("m1");
    for (let i = 0; i < stand.DATEV_STAND_HOECHSTENS + 1; i++) await buche(i === 0 ? "2026-01-01" : "2026-01-02", 100);
    const ergebnis = await stand.datevExportStand(2026, "m1");
    expect(ergebnis).toMatchObject({ neu: stand.DATEV_STAND_HOECHSTENS + 1, stornos: 0 });
    expect(ergebnis!.buchungen).toHaveLength(stand.DATEV_STAND_HOECHSTENS);
    expect(ergebnis!.buchungen.every((b) => b.date === "2026-01-02")).toBe(true);
  });

  it("nennt eine Buchung, die vor dem Export begann und erst danach fertig war", async () => {
    await buche("2026-01-10", 10_000);
    let weiter!: () => void;
    let gebucht!: () => void;
    const freigabe = new Promise<void>((resolve) => (weiter = resolve));
    const vorhanden = new Promise<void>((resolve) => (gebucht = resolve));
    const buchung = actorDb.withActor(inhaber.id, async (tx) => {
      const id = await ledger.post(tx, await ledger.openBooks(tx), {
        date: "2026-01-11",
        description: "Aufwand gleichzeitig",
        sourceType: "document",
        sourceId: crypto.randomUUID(),
        lines: [
          { account: "4900", debit: 100, credit: 0, taxCode: null },
          { account: "1200", debit: 0, credit: 100, taxCode: null },
        ],
      });
      gebucht();
      await freigabe;
      return id;
    });
    await vorhanden;
    const stapel = exportiere("m1");
    // Der Stapel ist gelesen, sein Eintrag im Protokoll wartet auf die Kette, die die Buchung noch hält
    await vi.waitFor(async () => {
      const wartend =
        await sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock' and query like '%datev_exports%'`;
      expect(wartend).toHaveLength(1);
    }, 10_000);
    weiter();
    const id = await buchung;
    expect((await stapel).bookings).toBe(1);
    expect(await stand.datevExportStand(2026, "m1")).toMatchObject({ neu: 1, buchungen: [{ id }] });
  });

  it("hält nur fest, was der Inhaber über den Knopf herunterlädt und was nicht abgelehnt wurde", async () => {
    await buche("2026-01-10", 10_000);
    await datev.datevExport(2026, new Date(), { id: "kanzlei", role: "steuerberatung", festhalten: true }, "m1");
    // Ohne den Knopf, etwa über einen Link: Die Datei kommt, sie zählt aber nicht als Export
    await datev.datevExport(2026, new Date(), { id: inhaber.id, role: "inhaber" }, "m1");
    // Freie oder gesperrte Instanz: Auch der Inhaber liest nur, der Download geht trotzdem
    await actorDb.runReadOnly(() => exportiere("m1"));
    await sql.begin(async (tx) => {
      await tx`select set_config('haben.actor', 'test-user', true)`;
      await tx`update company set datev_berater_nr = ''`;
    });
    await expect(exportiere("m1")).rejects.toThrow(/Berater- und Mandantennummer/);
    expect(await sql`select 1 from datev_exports`).toHaveLength(0);
  });

  it("steht im Änderungsprotokoll und lässt sich nicht ändern", async () => {
    await buche("2026-01-10", 10_000);
    await exportiere("m1");
    const [zeile] =
      await sql`select e.id, e.created_by, a.actor, a.action from datev_exports e join audit_log a on a.table_name = 'datev_exports' and a.row_id = e.id::text`;
    expect(zeile).toMatchObject({ created_by: "test-user", actor: "test-user", action: "INSERT" });
    await expect(sql`update datev_exports set period_to = '2026-12-31'`).rejects.toThrow();
    await expect(sql`delete from datev_exports`).rejects.toThrow();
    await expect(sql`truncate datev_exports`).rejects.toThrow();
  });
});
