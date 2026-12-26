import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { mitKontierung } from "../belege/test-kontierung.ts";

/*
 * Umbuchungen vom Zwischenkonto in ein späteres Jahr erst an ihrem Tag (#2201): Die Vorsteuer aus einem Leistungszeitraum
 * nach dem Belegdatum (#693) wird mit der Ausführung abziehbar (§ 15 Abs. 1 Satz 1 Nr. 1 UStG). Liegt dieser Tag in einem
 * späteren Jahr als dem laufenden, bucht Haben die Freigabe nicht schon beim Buchen des Belegs, sondern im stündlichen
 * Lauf an ihrem Tag, datiert auf diesen Tag. Fällt der Lauf aus (HABEN_SCHEDULER=off auf allen Instanzen, ein Fehler),
 * holt das Öffnen der Voranmeldung die fälligen Freigaben nach (Entscheidung des Maintainers); sonst fehlte die Vorsteuer
 * ohne Hinweis. Erfundener Fall: Software-Lizenz, 100,00 € netto, 19,00 € Vorsteuer.
 */
/** Eingabe eines Belegs, wie updateDocument sie nimmt */
type Eingabe = Parameters<typeof import("../belege/documents.ts").updateDocument>[2];

describe.skipIf(!testDatabaseUrl)("Fällige Freigaben: Öffnen der Voranmeldung, Ausweg für Kleinunternehmer (#2201)", () => {
  let figures: typeof import("./vat-figures.ts");
  let umsatzsteuer: typeof import("./index.ts");
  let documents: typeof import("../belege/documents.ts");
  let cancellation: typeof import("../belege/cancellation.ts");
  let guard: typeof import("../auswertungen/settings-guard.ts");
  let abgleich: typeof import("../auswertungen/abgleich.ts");
  let vorgang: typeof import("../auswertungen/abgleich-vorgang.ts");
  let sql: postgres.Sql;
  const actor = "freigabe-faellig";
  let lauf = 0;

  beforeAll(async () => {
    sql = await setupTestDb();
    figures = await import("./vat-figures.ts");
    umsatzsteuer = await import("./index.ts");
    documents = await import("../belege/documents.ts");
    cancellation = await import("../belege/cancellation.ts");
    guard = await import("../auswertungen/settings-guard.ts");
    abgleich = await import("../auswertungen/abgleich.ts");
    vorgang = await import("../auswertungen/abgleich-vorgang.ts");
  }, 60_000);

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await sql?.end();
  });

  /** Heute in Haben (today()): nur die Uhr der App, die Datenbank behält ihre */
  const amTag = (tag: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${tag}T12:00:00Z`) });

  /** Der stündliche Lauf an diesem Tag; wie viele Freigaben er gebucht hat */
  const faellige = async (heute: string) => {
    amTag(heute);
    const { gebucht, fehler } = await umsatzsteuer.runDueFreigaben(heute);
    expect(fehler).toEqual([]);
    return gebucht;
  };

  async function firma(optionen: { kontenrahmen?: "SKR03" | "SKR04"; versteuerung?: "ist" | "soll"; journalAb?: number } = {}) {
    await leeren(sql)`truncate document_cancellations, document_settlements, vat_returns, vat_return_submissions, year_closings,
      write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines, journal_entries,
      document_amounts, document_splits, documents, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban,
        versteuerung, kontenrahmen, rechtsform, kleinunternehmer, payment_term_days, journal_ab)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${optionen.versteuerung ?? "soll"}, ${optionen.kontenrahmen ?? "SKR03"},
              'einzelunternehmen', false, 14, ${optionen.journalAb ?? 2025})`;
  }

  /** Felder eines Eingangsbelegs über die Bank, 100,00 € netto zu 19 % */
  const felder = (input: { datum: string; von: string; bis: string }, nummer: string): Eingabe =>
    mitKontierung({
      supplierName: "Lizenzhaus Beispiel GmbH",
      supplierUstId: "",
      invoiceNumber: nummer,
      documentDate: input.datum,
      dueDate: null,
      serviceFrom: input.von,
      serviceTo: input.bis,
      category: "edv",
      payment: "bank",
      note: "",
      privateShare: 0,
      amounts: [{ taxRate: 1900, net: 10_000, tax: 1_900 }],
    });

  /** Gebuchter Eingangsbeleg über die Bank, 100,00 € netto zu 19 % */
  async function beleg(input: { datum: string; von: string; bis: string }) {
    lauf++;
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 94, lauf % 251, Math.floor(lauf / 251)]);
    const { id } = await documents.uploadDocument(actor, { bytes, filename: `lizenz-${lauf}.jpg` });
    await documents.updateDocument(actor, id, mitKontierung(felder(input, `L-${lauf}`)));
    await documents.bookDocument(actor, id);
    return { id, nummer: `L-${lauf}` };
  }

  const kz66 = async (year: number, month: number) => (await figures.computeVatFigures({ year, month })).kz66;
  const buchungenAb = async (tag: string) => Number((await sql`select count(*)::int as n from journal_entries where date >= ${tag}`)[0]!.n);
  const freigaben = async (id: string) =>
    (
      await sql`select date::text as date, kontenrahmen from journal_entries
                 where source_type = 'freigabe' and source_id = ${id} order by date, created_at`
    ).map((r) => ({ date: r.date as string, kontenrahmen: r.kontenrahmen as string }));
  const zwischenkonto = async () =>
    Number((await sql`select coalesce(sum(debit - credit), 0)::int as s from journal_lines where account in ('1548', '1434')`)[0]!.s);

  async function ohneAbweichung(monate: [number, number][]) {
    for (const [year, month] of monate) {
      expect(
        (await abgleich.vatAbgleich({ year, month })).zeilen.filter((z) => z.journal !== z.quelle),
        `${year}-${month}`,
      ).toEqual([]);
    }
    for (const year of new Set(monate.map(([y]) => y))) {
      expect(
        (await abgleich.euerAbgleich(year)).zeilen.filter((z) => z.journal !== z.quelle),
        `EÜR ${year}`,
      ).toEqual([]);
      expect(await vorgang.vorgangZeilen(year), `Vorgänge ${year}`).toEqual([]);
    }
  }

  // Im Dezember die Voranmeldung Januar geöffnet: Die Vorsteuer gehört in den Januar, die Umbuchung bucht aber erst der Lauf
  // am 31.01. Die Kennzahl zeigt bis dahin 0; die Vorprüfung sagt, warum, und nur für den Zeitraum mit dem Tag
  it("Tag im künftigen Zeitraum: Hinweis in der Vorprüfung, bis der Lauf die Umbuchung bucht", async () => {
    await firma({ kontenrahmen: "SKR03", versteuerung: "ist" });
    amTag("2026-12-10");
    await beleg({ datum: "2026-12-10", von: "2027-01-01", bis: "2027-01-31" });
    expect(await kz66(2027, 1)).toBe(0);

    const hinweis = await umsatzsteuer.kuenftigeFreigaben("2027-01-01", "2027-02-01", "2026-12-10");
    expect(hinweis).toEqual([
      {
        tone: "info",
        text: "Ein Beleg wartet auf die Umbuchung vom Zwischenkonto an einem Tag in diesem Zeitraum; Haben bucht sie an diesem Tag, bis dahin fehlt ihre Steuer in den Kennzahlen.",
        link: "/belege",
        belegFilter: "gebucht",
        kenntnis: true,
      },
    ]);
    // Die Vorprüfung des Monats zeigt ihn auch (#4061)
    const { monatsVorpruefung } = await import("../auswertungen/index.ts");
    expect((await monatsVorpruefung({ year: 2027, month: 1 }, "2027-01-15")).hinweise).toContainEqual(hinweis[0]);
    // Andere Zeiträume und ein vergangener Zeitraum: kein Hinweis
    expect(await umsatzsteuer.kuenftigeFreigaben("2026-12-01", "2027-01-01", "2026-12-10")).toEqual([]);
    expect(await umsatzsteuer.kuenftigeFreigaben("2027-02-01", "2027-03-01", "2026-12-10")).toEqual([]);

    // Nach dem Lauf am Tag ist die Steuer gebucht, der Hinweis entfällt
    expect(await faellige("2027-01-31")).toBe(1);
    expect(await kz66(2027, 1)).toBe(1_900);
    expect(await umsatzsteuer.kuenftigeFreigaben("2027-01-01", "2027-02-01", "2027-01-31")).toEqual([]);
  });

  it("Tag vorbei, Lauf nicht gelaufen: das Öffnen der Voranmeldung bucht die Freigabe auf ihren Tag, einmal", async () => {
    await firma({ kontenrahmen: "SKR04", versteuerung: "ist" });
    amTag("2026-12-10");
    const { id } = await beleg({ datum: "2026-12-10", von: "2027-01-01", bis: "2027-01-31" });
    amTag("2027-02-10");
    expect(await kz66(2027, 1)).toBe(0);

    expect(await umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-10")).toEqual([]);
    expect(await freigaben(id)).toEqual([{ date: "2027-01-31", kontenrahmen: "SKR04" }]);
    expect(await kz66(2027, 1)).toBe(1_900);
    expect(await zwischenkonto()).toBe(0);
    await ohneAbweichung([
      [2026, 12],
      [2027, 1],
    ]);

    // Noch einmal geöffnet, dann der Lauf: nichts doppelt
    expect(await umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-11")).toEqual([]);
    expect(await faellige("2027-02-11")).toBe(0);
    expect(await freigaben(id)).toHaveLength(1);
  });

  it("vor ihrem Tag bucht das Öffnen nichts ins Jahr der Leistung", async () => {
    await firma();
    amTag("2026-12-10");
    const { id } = await beleg({ datum: "2026-12-10", von: "2027-01-01", bis: "2027-03-31" });
    amTag("2027-01-15");
    expect(await umsatzsteuer.freigabenVorDerVoranmeldung("2027-01-15")).toEqual([]);
    expect(await freigaben(id)).toEqual([]);
    expect(await buchungenAb("2027-01-01")).toBe(0);
  });

  it("schlägt eine Freigabe fehl, meldet die Vorprüfung es, statt still zu schweigen", async () => {
    const kaputt = async () => ({ gebucht: 0, fehler: ["Freigabe zu Beleg x: Testfehler"] });
    const meldungen = await umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-10", kaputt);
    expect(meldungen).toEqual([
      expect.objectContaining({ tone: "warn", link: "/belege", belegFilter: "gebucht", text: expect.stringMatching(/Testfehler.*fehlt in der Voranmeldung/) }),
    ]);
  });

  it("Ausweg für Kleinunternehmer: stornieren, solange der Dezember nicht gemeldet ist, und ohne Vorsteuer neu erfassen", async () => {
    await firma();
    amTag("2026-12-10");
    const lizenz = { datum: "2026-12-10", von: "2027-01-01", bis: "2027-12-31" };
    const { id, nummer } = await beleg(lizenz);
    amTag("2027-01-05");
    expect((await guard.settingsLocks("2027-01-05")).kleinunternehmer).toMatch(/storniere diese Belege/);

    await cancellation.cancelDocument(actor, id, { reason: "Kleinunternehmer ab 2027" }, "2027-01-05");
    const neu = await cancellation.reenterDocument(actor, id);
    await documents.updateDocument(actor, neu, mitKontierung({ ...felder(lizenz, nummer), vorsteuerAnteil: 0 }));
    await documents.bookDocument(actor, neu);

    expect(await buchungenAb("2027-01-01")).toBe(0);
    expect(await zwischenkonto()).toBe(0);
    expect((await guard.settingsLocks("2027-01-05")).kleinunternehmer).toBeNull();
  });

  it("mit Lesezugriff (Steuerberatung) bucht das Öffnen nichts und warnt, was aussteht", async () => {
    await firma();
    amTag("2026-12-10");
    const { id } = await beleg({ datum: "2026-12-10", von: "2027-01-01", bis: "2027-01-31" });
    amTag("2027-02-10");
    const { runReadOnly } = await import("../../db/actor.ts");
    const meldungen = await runReadOnly(() => umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-10"));
    expect(meldungen).toEqual([expect.objectContaining({ tone: "warn", text: expect.stringMatching(/^1 fällige Umbuchung .* steht noch aus/) })]);
    expect(await freigaben(id)).toEqual([]);
    // Die KI-Werkzeuge buchen ebenso nichts und warnen gleich (Entscheidung von Thomas)
    const { MCP_TOOLS } = await import("../mcp/tools.ts");
    for (const name of ["umsatzsteuer_voranmeldung", "ustva_ausfuellliste"]) {
      const ergebnis = (await MCP_TOOLS.find((t) => t.name === name)!.run({ zeitraum: "2027-01" }, { today: "2027-02-10" })) as {
        vorpruefung: { hinweis: string }[];
      };
      expect(
        ergebnis.vorpruefung.map((v) => v.hinweis),
        name,
      ).toContainEqual(expect.stringMatching(/^1 fällige Umbuchung .* steht noch aus/));
    }
    expect(await freigaben(id)).toEqual([]);
    // Der Inhaber öffnet sie: gebucht, keine Warnung mehr
    expect(await umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-10")).toEqual([]);
    expect(await runReadOnly(() => umsatzsteuer.freigabenVorDerVoranmeldung("2027-02-10"))).toEqual([]);
  });
});
