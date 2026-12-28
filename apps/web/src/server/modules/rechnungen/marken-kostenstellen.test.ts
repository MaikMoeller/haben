import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Umsatz je Marke (#245): KOST1 und KOST2 des Markenprofils werden Vorgabe eines neuen Rechnungsentwurfs und seiner
 * Positionen, egal woher er kommt. Eine eigene Wahl geht vor, festgeschriebene Rechnungen bleiben. Alle Daten sind erfunden.
 */

describe.skipIf(!testDatabaseUrl)("Kostenstellen des Markenprofils in Rechnungen (Postgres, #245)", () => {
  let sql: postgres.Sql;
  let rechnungen: typeof import("./index.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  let kostenstellen: typeof import("../kostenstellen/index.ts");
  const actor = "test-user";
  let contactId: string;
  let studio: string;
  let kostStudio: string;
  let kostProjekt: string;
  let teamStudio: string;
  let teamNord: string;

  beforeAll(async () => {
    sql = await setupTestDb();
    rechnungen = await import("./index.ts");
    stammdaten = await import("../stammdaten/index.ts");
    kostenstellen = await import("../kostenstellen/index.ts");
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
    await leeren(sql)`truncate journal_lines, journal_entries, invoice_lines, invoices, recurring_invoices, invoice_number_counters,
      quote_lines, quotes, quote_number_counters, contact_versions, contacts, letterhead_profiles, cost_centers, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, bic, bank)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'COBADEFFXXX', 'Commerzbank')`;
    kostStudio = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "STUDIO", name: "Marke Studio" });
    kostProjekt = await kostenstellen.createCostCenter(actor, { dimension: "kost1", code: "PROJEKT", name: "Projekt" });
    teamStudio = await kostenstellen.createCostCenter(actor, { dimension: "kost2", code: "TEAM_S", name: "Team Studio" });
    teamNord = await kostenstellen.createCostCenter(actor, { dimension: "kost2", code: "TEAM_N", name: "Team Nord" });
    studio = await stammdaten.markenprofilAnlegen(actor, profil(kostStudio, teamStudio));
    contactId = (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name: "Nordwerk Software GmbH",
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "kunde@example.com",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
        letterheadProfileId: studio,
      })
    ).id;
  });

  const line = { description: "Gestaltung", quantity: 1000, unit: "Psch." as const, unitPrice: 100_000, taxRate: 1900 as const };
  const eingabe = async (extra: Partial<import("./index.ts").DraftInput> = {}) => ({
    ...(await rechnungen.newDraftDefaults("2026-09-05")),
    contactId,
    lines: [line],
    ...extra,
  });
  const vorgabe = async (id: string) => (await sql`select default_kost1_id, default_kost2_id from invoices where id = ${id}`.values())[0];
  const positionen = async (id: string) => [...(await sql`select kost1_id, kost2_id from invoice_lines where invoice_id = ${id} order by position`.values())];
  const OHNE = [null, null];

  it("ein neuer Entwurf ohne Angabe bekommt sie vom Profil des Kunden, eine Position mit eigener Angabe behält sie", async () => {
    const draft = await rechnungen.createDraft(
      actor,
      await eingabe({
        lines: [line, { ...line, kost1Id: kostProjekt }, { ...line, kost1Id: null, kost2Id: teamNord }],
      }),
    );
    expect(await vorgabe(draft.id)).toEqual([kostStudio, teamStudio]);
    expect(await positionen(draft.id)).toEqual([
      [kostStudio, teamStudio],
      [kostProjekt, teamStudio],
      [null, teamNord],
    ]);
  });

  it("ist KOST1 anders vergeben, reicht dem Profil die KOST2; beide Felder gelten für sich", async () => {
    await stammdaten.markenprofilAendern(actor, studio, profil(null, teamStudio));
    const nurKost2 = await rechnungen.createDraft(actor, await eingabe());
    const eigeneKost1 = await rechnungen.createDraft(actor, await eingabe({ defaultKost1Id: kostProjekt }));
    expect([await vorgabe(nurKost2.id), await positionen(nurKost2.id)]).toEqual([[null, teamStudio], [[null, teamStudio]]]);
    expect([await vorgabe(eigeneKost1.id), await positionen(eigeneKost1.id)]).toEqual([[kostProjekt, teamStudio], [[kostProjekt, teamStudio]]]);
  });

  it("ohne Kostenstelle am Profil, mit einer archivierten oder mit „keine“ aus dem Editor bleibt der Entwurf ohne", async () => {
    const anStandard = await rechnungen.createDraft(actor, await eingabe({ letterheadProfileId: null }));
    const bewusstOhne = await rechnungen.createDraft(actor, await eingabe({ defaultKost1Id: null, defaultKost2Id: null }));
    await kostenstellen.setCostCenterArchived(actor, kostStudio, true);
    await kostenstellen.setCostCenterArchived(actor, teamStudio, true);
    const archiviert = await rechnungen.createDraft(actor, await eingabe());
    for (const { id } of [anStandard, bewusstOhne, archiviert]) {
      expect(await vorgabe(id)).toEqual(OHNE);
      expect(await positionen(id)).toEqual([OHNE]);
    }
  });

  it("eine Anzahlung bekommt keine, eine Teilleistung schon", async () => {
    const anzahlung = await rechnungen.createDraft(actor, await eingabe({ variant: "abschlag" }));
    const teilleistung = await rechnungen.createDraft(actor, await eingabe({ variant: "abschlag", advanceType: "teilleistung" }));
    expect([await vorgabe(anzahlung.id), await positionen(anzahlung.id)]).toEqual([OHNE, [OHNE]]);
    expect([await vorgabe(teilleistung.id), await positionen(teilleistung.id)]).toEqual([[kostStudio, teamStudio], [[kostStudio, teamStudio]]]);
  });

  it.each([
    ["bei EÜR nur mit dem Rest, die Anzahlung ist schon ohne gebucht", "einzelunternehmen", { STUDIO: 70_000, ohne: 30_000 }],
    ["bei Bilanzierung mit der ganzen Leistung", "gmbh", { STUDIO: 100_000 }],
  ])("die Schlussrechnung nach einer Anzahlung steht %s unter der Marke", async (_fall, rechtsform, erwartet) => {
    await sql`update company set rechtsform = ${rechtsform}`;
    const anzahlung = await rechnungen.createDraft(actor, await eingabe({ variant: "abschlag", lines: [{ ...line, unitPrice: 30_000 }] }));
    await rechnungen.finalizeInvoice(actor, anzahlung.id, kleinunternehmerStand);
    const schluss = await rechnungen.createDraft(actor, await eingabe({ variant: "schluss", deducts: [anzahlung.id], serviceFrom: "2026-09-05" }));
    await rechnungen.finalizeInvoice(actor, schluss.id, kleinunternehmerStand);
    const zeilen = await sql<{ kost1: string | null; betrag: number }[]>`select l.kost1, sum(l.credit - l.debit)::int as betrag
      from journal_lines l where l.account = '8400' group by l.kost1`;
    expect(Object.fromEntries(zeilen.map(({ kost1, betrag }) => [kost1 ?? "ohne", betrag]))).toEqual(erwartet);
  });

  it("eine neue Schlussrechnung nach einem Storno nennt die Rechnung, deren Kostenstellen sie übernehmen muss", async () => {
    await sql`update company set rechtsform = 'gmbh'`;
    await stammdaten.markenprofilAendern(actor, studio, profil(null, null));
    const anzahlung = await rechnungen.createDraft(actor, await eingabe({ variant: "abschlag", lines: [{ ...line, unitPrice: 30_000 }] }));
    await rechnungen.finalizeInvoice(actor, anzahlung.id, kleinunternehmerStand);
    const schluss = async () => rechnungen.createDraft(actor, await eingabe({ variant: "schluss", deducts: [anzahlung.id], serviceFrom: "2026-09-05" }));
    const alt = await rechnungen.finalizeInvoice(actor, (await schluss()).id, kleinunternehmerStand);
    await rechnungen.cancelInvoice(actor, alt.id, "2026-09-06");
    await stammdaten.markenprofilAendern(actor, studio, profil(kostStudio, null));
    const neu = await schluss();
    await expect(rechnungen.finalizeInvoice(actor, neu.id, kleinunternehmerStand)).rejects.toThrow(
      `denselben Kostenstellen und Erlöskonten zu wie in ${alt.number}`,
    );
  });

  it("die Rechnungsliste nennt das Profil, auch festgeschrieben und am Storno; eine Korrektur bekommt keine neue Vorgabe", async () => {
    const rechnung = await rechnungen.createDraft(actor, await eingabe());
    await rechnungen.finalizeInvoice(actor, rechnung.id, kleinunternehmerStand);
    await stammdaten.markenprofilAendern(actor, studio, profil(kostProjekt, teamNord));
    const korrektur = await rechnungen.createCorrection(actor, rechnung.id, "2026-09-06");
    expect([await vorgabe(korrektur.id), await positionen(korrektur.id)]).toEqual([OHNE, [[kostStudio, teamStudio]]]);
    await rechnungen.deleteDraft(actor, korrektur.id);
    const storno = await rechnungen.cancelInvoice(actor, rechnung.id, "2026-09-07");
    const anStandard = await rechnungen.createDraft(actor, await eingabe({ letterheadProfileId: null }));
    // null zählt der Filter zum Standardprofil (lib/rechnungsliste.ts)
    const liste = new Map((await rechnungen.listInvoices("2026-09-10")).map((r) => [r.id, r.markenprofil]));
    expect([liste.get(rechnung.id), liste.get(storno.id), liste.get(anStandard.id)]).toEqual([studio, studio, null]);
  });

  it.each([
    ["mit dem Profil des Angebots", null],
    ["nach dessen Löschen mit dem des Kunden", "Verlag"],
  ])(
    "wird die Kostenstelle archiviert, während ein Angebot mit Auswahl zur Rechnung wird, warten beide nicht aufeinander: %s",
    async (_fall, angebotsprofil) => {
      const letterheadProfileId = angebotsprofil ? await stammdaten.markenprofilAnlegen(actor, { ...profil(kostProjekt, null), name: angebotsprofil }) : studio;
      const angebot = await rechnungen.createQuoteDraft(actor, {
        ...(await rechnungen.newQuoteDefaults("2026-09-05")),
        contactId,
        letterheadProfileId,
        lines: [
          { ...line, kind: null },
          { ...line, kind: "optional" },
        ],
      });
      await rechnungen.finalizeQuote(actor, angebot.id);
      if (angebotsprofil) await stammdaten.markenprofilLoeschen(actor, letterheadProfileId);
      const { rechnung } = await sql.begin(async (tx) => {
        await tx`select id from cost_centers where id = ${kostStudio} for update`;
        const [{ pid }] = await tx<[{ pid: number }]>`select pg_backend_pid() as pid`;
        const laeuft = rechnungen.quoteToInvoice(actor, angebot.id, "2026-09-10", null, { choices: [2] });
        laeuft.catch(() => {});
        await expect.poll(async () => (await sql`select 1 from pg_stat_activity where ${pid} = any(pg_blocking_pids(pid))`).length).toBe(1);
        await tx`update cost_centers set archived_at = now() where id = ${kostStudio}`;
        return { rechnung: laeuft };
      });
      expect(await positionen((await rechnung).id)).toEqual([
        [null, teamStudio],
        [null, teamStudio],
      ]);
    },
  );

  it("Auswertungen › Kostenstellen zeigt mit dem Filter den Ertrag der Marke, auch wenn die andere Dimension je Position wechselt (#3669)", async () => {
    const { kostenstellenBericht } = await import("../auswertungen/index.ts");
    const lines = [line, { ...line, unitPrice: 50_000, kost2Id: teamNord }, { ...line, unitPrice: 7_000, kost1Id: kostProjekt }];
    for (const extra of [{ lines }, { letterheadProfileId: null, lines: [{ ...line, unitPrice: 900 }] }]) {
      const { id } = await rechnungen.createDraft(actor, await eingabe(extra));
      await rechnungen.finalizeInvoice(actor, id, kleinunternehmerStand);
    }
    const ertraege = async (filter: { kost1?: string; kost2?: string }) =>
      (await kostenstellenBericht({ ...filter, seite: 1 })).gruppen.map(({ kost1, kost2, ertrag }) => [kost1, kost2, ertrag]);
    expect(await ertraege({ kost1: "STUDIO" })).toEqual([
      ["STUDIO", "TEAM_N", 50_000],
      ["STUDIO", "TEAM_S", 100_000],
    ]);
    expect(await ertraege({ kost2: "TEAM_S" })).toEqual([
      ["PROJEKT", "TEAM_S", 7_000],
      ["STUDIO", "TEAM_S", 100_000],
    ]);
    expect(await ertraege({ kost1: "" })).toEqual([[null, null, 900]]);
  });

  it("die Rechnung aus einem Angebot bekommt die des Angebotsprofils", async () => {
    const entwurf = await rechnungen.createQuoteDraft(actor, {
      ...(await rechnungen.newQuoteDefaults("2026-09-05")),
      contactId,
      lines: [{ ...line, kind: null }],
    });
    await rechnungen.finalizeQuote(actor, entwurf.id);
    const rechnung = await rechnungen.quoteToInvoice(actor, entwurf.id, "2026-09-10");
    expect([await vorgabe(rechnung.id), await positionen(rechnung.id)]).toEqual([[kostStudio, teamStudio], [[kostStudio, teamStudio]]]);
  });

  it.each([
    ["SKR03", "8400", "ist"],
    ["SKR04", "4400", "soll"],
  ])(
    "wiederkehrende Rechnung: Der Erlös steht unter den Kostenstellen der Marke; das Storno behält sie nach einem Wechsel am Profil (%s, %s, %s)",
    async (kontenrahmen, konto, versteuerung) => {
      await sql`update company set kontenrahmen = ${kontenrahmen}, versteuerung = ${versteuerung}`;
      const vorlage = await rechnungen.createRecurring(actor, {
        name: "Wartung",
        active: true,
        contactId,
        format: "zugferd",
        paymentTermDays: 14,
        note: "",
        taxTreatment: "regulaer",
        exemptionReason: "",
        lines: [line, { ...line, unitPrice: 5_000, kost1Id: null, kost2Id: null }],
        recurrence: "P1M",
        nextDate: "2026-09-30",
        endDate: "2026-09-30",
        servicePeriod: "laufend",
        mode: "festschreiben",
      });
      expect(await rechnungen.runDueRecurring("2026-09-30", kleinunternehmerStand)).toMatchObject({ created: 1, finalized: 1, errors: [] });
      const [rechnung] = (await rechnungen.getRecurring(vorlage.id))!.invoices;
      expect(await positionen(rechnung!.id)).toEqual([[kostStudio, teamStudio], OHNE]);
      const erloese = async (id: string) =>
        sql`select l.kost1, l.kost2, (l.credit - l.debit)::int as betrag from journal_lines l join journal_entries e on e.id = l.entry_id
          where e.source_id = ${id} and l.account = ${konto} order by l.kost1 nulls last`;
      expect(await erloese(rechnung!.id)).toEqual([
        { kost1: "STUDIO", kost2: "TEAM_S", betrag: 100_000 },
        { kost1: null, kost2: null, betrag: 5_000 },
      ]);

      await stammdaten.markenprofilAendern(actor, studio, profil(kostProjekt, teamNord));
      expect(await positionen(rechnung!.id)).toEqual([[kostStudio, teamStudio], OHNE]);
      const storno = await rechnungen.cancelInvoice(actor, rechnung!.id, "2026-10-01");
      expect(await positionen(storno.id)).toEqual([[kostStudio, teamStudio], OHNE]);
      expect(await erloese(storno.id)).toEqual([
        { kost1: "STUDIO", kost2: "TEAM_S", betrag: -100_000 },
        { kost1: null, kost2: null, betrag: -5_000 },
      ]);
    },
  );
});
