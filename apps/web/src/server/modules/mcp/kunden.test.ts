import { KUNDEN_STATUS_LABEL, type KundenStatus } from "@haben/core";
import { defaultParseSearch } from "@tanstack/react-router";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { kundenSuche, kundenWahl } from "../../../lib/kunden-auswahl.ts";
import { ohneTrigger, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/*
 * Werkzeug kunden (#3181): dieselben Zeilen und Zahlen wie die Seite Auswertungen › Kunden. Verglichen wird mit der CSV, die
 * die Seite unter dem gelieferten Link lädt, dazu von Hand gerechnete Zahlen. Alle Daten sind erfunden.
 */

const HEUTE = "2026-07-10";

interface Kunde {
  name: string;
  status: KundenStatus;
  letzteRechnung: string | null;
  umsatzNetto: number;
  anteil: number;
  vorjahrNetto: number;
  rechnungen: number;
  zahlungsdauer: { tageBisZahlung: number; tageUeberFaelligkeit: number; puenktlich: number } | null;
  mahnungen: number;
  ausgebucht: { rechnungen: number; brutto: number };
  link: string;
}
interface Antwort {
  zeitraum: { von: string; bis: string; bezeichnung: string };
  stichtag: string;
  umsatzNetto: number;
  abhaengigkeit: { top1: number; top3: number; top5: number };
  total: number;
  gekuerzt: boolean;
  kunden: Kunde[];
  link: string;
}

describe.skipIf(!testDatabaseUrl)("MCP: Kundenauswertung (Postgres, #3181)", () => {
  let sql: postgres.Sql;
  let mcp: typeof import("./index.ts");
  let server: typeof import("./server.ts");
  let tools: typeof import("./tools.ts");
  let auswertungen: typeof import("../auswertungen/index.ts");
  let bank: typeof import("../bank/index.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let dunning: typeof import("../rechnungen/dunning.ts");
  let stammdaten: typeof import("../stammdaten/index.ts");
  const actor = "test-user";
  let alster: string;

  const kontakt = async (name: string) =>
    (
      await stammdaten.createContact(actor, {
        kundennummer: "",
        name,
        strasse: "Hafenstraße 5",
        plz: "20457",
        ort: "Hamburg",
        land: "DE",
        email: "",
        ustId: "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id;

  async function rechnung(contactId: string, issueDate: string, net: number) {
    const draft = await invoices.createDraft(actor, {
      contactId,
      issueDate,
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Leistung", quantity: 1000, unit: "Psch." as const, unitPrice: net, taxRate: 1900 as const }],
    });
    return invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand);
  }

  /**
   * 2026 netto 60.000, 25.000 und 15.000 €: Alster regelmäßig, davon eine Rechnung zehn Tage zu spät und eine vier Tage zu früh
   * bezahlt; Brücke neu, zweimal gemahnt und zum Teil ausgebucht; Cuxhaven nur mit einer Rechnung vom 20.12., also nach heute.
   * Deich kauft seit Oktober 2025 nicht mehr.
   */
  async function vorgaenge() {
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen, rechtsform)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', 'soll', 'SKR03', 'gmbh')`;
    alster = await kontakt("Alster Reederei GmbH");
    const [bruecke, cuxhaven, deich] = [await kontakt("Brücke Bau KG"), await kontakt("Cuxhaven Handel e.K."), await kontakt("Deich Technik GmbH")];
    for (const tag of ["2025-08-15", "2025-09-15", "2025-10-15"]) await rechnung(deich, tag, 1_000_00);
    await rechnung(alster, "2025-12-05", 10_000_00);
    const spaet = await rechnung(alster, "2026-05-05", 20_000_00);
    const frueh = await rechnung(alster, "2026-06-05", 20_000_00);
    await rechnung(alster, "2026-07-05", 20_000_00);
    const offen = await rechnung(bruecke, "2026-06-10", 25_000_00);
    await rechnung(cuxhaven, "2026-12-20", 15_000_00);

    const [konto] = await sql`insert into bank_accounts (name, iban, purpose) values ('Girokonto', 'DE12120300001234567890', 'geschaeft') returning id`;
    const [imp] = await sql`insert into bank_imports (bank_account_id, filename, sha256, format, added, skipped)
      values (${konto!.id}, 'auszug.csv', 'sha-kunden', 'csv', 2, 0) returning id`;
    for (const [tag, invoiceId] of [
      ["2026-05-29", spaet.id],
      ["2026-06-15", frueh.id],
    ] as const) {
      const [eingang] = await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, counterparty_name, purpose, dedup_hash)
        values (${konto!.id}, ${imp!.id}, ${tag}, 2380000, 'Alster', 'Zahlung', ${`kunden-${tag}`}) returning id`;
      await bank.allocate(actor, { kind: "invoice", transactionId: eingang!.id, invoiceId, amount: 23_800_00 });
    }
    for (const [level, tag, dueDate] of [
      [1, "2026-06-26", "2026-07-03"],
      [2, "2026-07-06", "2026-07-20"],
    ] as const)
      await dunning.createDunning(
        actor,
        { invoiceId: offen.id, level, dueDate, fee: 0, flatFee: false, interest: null, intro: "Bitte zahlen.", closing: "" },
        tag,
      );
    await bank.writeOff(actor, { kind: "forderungsausfall", invoiceId: offen.id, date: "2026-07-08", amount: 1_190_00 });

    // 2024 mit einer Rechnung ohne Kontakt
    await sql`insert into invoices (kind, status, number, locked_at, issue_date, due_date, net, tax, gross, buyer, contact_id) values
      ('rechnung', 'final', 'ALT-1', now(), '2024-03-01', '2024-03-15', 7500000, 0, 7500000, '{"name":"Alster Reederei GmbH"}'::jsonb, ${alster}),
      ('rechnung', 'final', 'ALT-2', now(), '2024-04-01', '2024-04-15', 2500000, 0, 2500000, '{"name":"Laufkundschaft"}'::jsonb, null)`;

    // 2022 vier Kunden mit krummen Anteilen
    for (const [name, netto] of [
      ["Elbe Kontor GmbH", 40_000_00],
      ["Förde Werft KG", 30_000_00],
      ["Geest Handel e.K.", 20_000_00],
      ["Hallig Tours GmbH", 6_000_00],
    ] as const)
      await sql`insert into invoices (kind, status, number, locked_at, issue_date, due_date, net, tax, gross, buyer, contact_id) values
        ('rechnung', 'final', ${`ALT-${name}`}, now(), '2022-03-01', '2022-03-15', ${netto}, 0, ${netto}, jsonb_build_object('name', ${name}::text), ${await kontakt(name)})`;
  }

  beforeAll(async () => {
    sql = await setupTestDb();
    await sql`insert into "user"(id,name,email,role) values (${actor}, 'Testinhaber', 'inhaber@example.de', 'inhaber')`;
    mcp = await import("./index.ts");
    server = await import("./server.ts");
    tools = await import("./tools.ts");
    auswertungen = await import("../auswertungen/index.ts");
    bank = await import("../bank/index.ts");
    invoices = await import("../rechnungen/index.ts");
    dunning = await import("../rechnungen/dunning.ts");
    stammdaten = await import("../stammdaten/index.ts");
    await vorgaenge();
    await mcp.setMcpEnabled(actor, true);
  }, 60_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(() => server.resetRateLimitForTests());

  // Eingabe wie der MCP-Server sie prüft, mit den Standardwerten des Schemas
  const kunden = (args: Record<string, unknown> = {}, today = HEUTE) => {
    const tool = tools.MCP_TOOLS.find((t) => t.name === "kunden")!;
    return tool.run(z.object(tool.input).parse(args), { today }) as Promise<Antwort>;
  };
  const namen = (a: Antwort) => a.kunden.map((k) => k.name);

  /** Jede Zahl der Antwort steht so in der CSV der Seite unter dem Link, in derselben Reihenfolge, und keine Zeile fehlt */
  async function gleichDerSeite(a: Antwort) {
    const url = new URL(a.link);
    expect(url.pathname).toBe("/auswertungen/kunden");
    const suche = kundenSuche.parse(defaultParseSearch(url.search));
    const wahl = kundenWahl(suche, (await stammdaten.loadCompany()).wirtschaftsjahrBeginn);
    expect(a.zeitraum).toMatchObject(wahl.zeitraum);
    const { csv } = await auswertungen.kundenDatei(wahl, suche, HEUTE);
    const zahl = (text: string) => (text === "" ? null : Number(text.replace(",", ".")));
    expect(
      a.kunden.map((k) => [
        k.name,
        k.umsatzNetto,
        k.anteil,
        k.vorjahrNetto,
        k.rechnungen,
        k.zahlungsdauer?.tageBisZahlung ?? null,
        k.zahlungsdauer?.tageUeberFaelligkeit ?? null,
        k.zahlungsdauer?.puenktlich ?? null,
        k.mahnungen,
        k.ausgebucht.rechnungen,
        k.ausgebucht.brutto,
        KUNDEN_STATUS_LABEL[k.status],
        k.letzteRechnung ?? "",
      ]),
    ).toEqual(
      csv
        .trimEnd()
        .split("\r\n")
        .slice(1)
        .map((zeile) => zeile.split(";"))
        .map((felder) => felder.map((feld, i) => (i === 0 || i > 10 ? feld : zahl(feld)))),
    );
  }

  it("ohne Angaben das laufende Jahr: von Hand gerechnete Zahlen, nur die Felder der Tabelle, gleich der Seite", async () => {
    const a = await kunden();
    expect(a).toEqual({
      heute: HEUTE,
      zeitraum: { von: "2026-01-01", bis: "2026-12-31", bezeichnung: "2026" },
      vorjahr: { von: "2025-01-01", bis: "2025-12-31", bezeichnung: "2025" },
      stichtag: HEUTE,
      schwelle: 3,
      umsatzNetto: 100_000,
      ohneKontakt: { umsatzNetto: 0, rechnungen: 0 },
      abhaengigkeit: { top1: 60, top3: 100, top5: 100 },
      total: 4,
      limit: 50,
      offset: 0,
      gekuerzt: false,
      kunden: [
        {
          name: "Alster Reederei GmbH",
          status: "wiederkehrend",
          letzteRechnung: "2026-07-05",
          umsatzNetto: 60_000,
          anteil: 60,
          vorjahrNetto: 10_000,
          rechnungen: 3,
          // Vom 05.05., fällig 19.05., bezahlt 29.05.: 24 und 10 Tage. Vom 05.06., fällig 19.06., bezahlt 15.06.: 10 und -4 Tage
          zahlungsdauer: { tageBisZahlung: 17, tageUeberFaelligkeit: 3, puenktlich: 50 },
          mahnungen: 0,
          ausgebucht: { rechnungen: 0, brutto: 0 },
          link: `http://localhost:3000/kontakte/${alster}`,
        },
        expect.objectContaining({
          name: "Brücke Bau KG",
          status: "neu",
          umsatzNetto: 25_000,
          anteil: 25,
          zahlungsdauer: null,
          mahnungen: 2,
          ausgebucht: { rechnungen: 1, brutto: 1_190 },
        }),
        // Die einzige Rechnung liegt nach heute
        expect.objectContaining({ name: "Cuxhaven Handel e.K.", status: "neu", letzteRechnung: "2026-12-20", umsatzNetto: 15_000, anteil: 15 }),
        expect.objectContaining({ name: "Deich Technik GmbH", status: "eingeschlafen", letzteRechnung: "2025-10-15", umsatzNetto: 0, vorjahrNetto: 3_000 }),
      ],
      link: "http://localhost:3000/auswertungen/kunden?jahr=2026&zeitraum=jahr&schwelle=3",
    });
    await gleichDerSeite(a);
  });

  it("status und limit kürzen nur die Liste: Summen und Anteile gelten weiter für alle Kunden", async () => {
    const fuerAlle = { umsatzNetto: 100_000, abhaengigkeit: { top1: 60, top3: 100, top5: 100 } };
    const erste = await kunden({ limit: 1 });
    expect(erste).toMatchObject({ ...fuerAlle, total: 4, gekuerzt: true });
    expect(namen(erste)).toEqual(["Alster Reederei GmbH"]);
    const letzte = await kunden({ limit: 1, offset: 3 });
    expect(letzte).toMatchObject({ ...fuerAlle, total: 4, gekuerzt: false });
    expect(namen(letzte)).toEqual(["Deich Technik GmbH"]);

    // Eingeschlafene stehen ohne Umsatz am Ende; mit status kommen sie auch bei kleinem limit
    const still = await kunden({ status: "eingeschlafen", limit: 1 });
    expect(still).toMatchObject({ ...fuerAlle, total: 1, gekuerzt: false });
    expect(namen(still)).toEqual(["Deich Technik GmbH"]);
    await gleichDerSeite(still);
    const neu = await kunden({ status: "neu" });
    expect(neu.kunden.map((k) => [k.name, k.anteil])).toEqual([
      ["Brücke Bau KG", 25],
      ["Cuxhaven Handel e.K.", 15],
    ]);
    await gleichDerSeite(neu);
  });

  it("schwelle: am 10.07. ist die Rechnung vom 15.10. mehr als acht, aber nicht mehr als neun Monate her", async () => {
    expect(namen(await kunden({ status: "eingeschlafen", schwelle: 8 }))).toEqual(["Deich Technik GmbH"]);
    const neun = await kunden({ schwelle: 9 });
    expect(neun).toMatchObject({ schwelle: 9 });
    expect(namen(neun)).not.toContain("Deich Technik GmbH");
    await gleichDerSeite(neun);
  });

  it("vergangener Zeitraum: Status an dessen letztem Tag; Quartal und Monat wie die Seite", async () => {
    const vorher = await kunden({ zeitraum: "2025" });
    expect(vorher.stichtag).toBe("2025-12-31");
    expect(vorher.kunden.map((k) => [k.name, k.status, k.umsatzNetto])).toContainEqual(["Deich Technik GmbH", "neu", 3_000]);
    // Auch die letzte Rechnung gilt am Stichtag, die von 2026 zählen hier nicht
    expect(vorher.kunden.find((k) => k.name === "Alster Reederei GmbH")!.letzteRechnung).toBe("2025-12-05");
    await gleichDerSeite(vorher);
    for (const [zeitraum, umsatzNetto] of [
      ["2026-Q2", 65_000],
      ["2026-06", 45_000],
    ] as const) {
      const a = await kunden({ zeitraum });
      expect(a.umsatzNetto).toBe(umsatzNetto);
      await gleichDerSeite(a);
    }
  });

  it("Rechnungen ohne Kontakt zählen zum Gesamtumsatz und stehen gesondert", async () => {
    const a = await kunden({ zeitraum: "2024" });
    expect(a).toMatchObject({ umsatzNetto: 100_000, ohneKontakt: { umsatzNetto: 25_000, rechnungen: 1 }, abhaengigkeit: { top1: 75, top3: 75 } });
    expect(a.kunden.map((k) => [k.name, k.anteil])).toEqual([["Alster Reederei GmbH", 75]]);
  });

  it("mehr als drei Kunden: Anteile der größten drei und fünf unterscheiden sich, zwei Nachkommastellen bleiben", async () => {
    // Von 96.000 €: 40.000, 30.000, 20.000 und 6.000
    const a = await kunden({ zeitraum: "2022" });
    expect(a).toMatchObject({ umsatzNetto: 96_000, abhaengigkeit: { top1: 41.67, top3: 93.75, top5: 100 } });
    expect(a.kunden.map((k) => k.anteil)).toEqual([41.67, 31.25, 20.83, 6.25]);
    await gleichDerSeite(a);
  });

  it("leerer Zeitraum: keine Kunden, Summen und Anteile null", async () => {
    const a = await kunden({ zeitraum: "2020" });
    expect(a).toMatchObject({ umsatzNetto: 0, abhaengigkeit: { top1: 0, top3: 0, top5: 0 }, total: 0, gekuerzt: false, kunden: [] });
  });

  it("abweichendes Wirtschaftsjahr ab Oktober: Vorgabe, Quartal und Monat wie die Seite", async () => {
    // Mit Buchungen lässt die Datenbank den Beginn nicht mehr ändern; die Auswertung liest nur Rechnungen
    const beginn = (monat: number) => ohneTrigger(sql, (tx) => tx`update company set wirtschaftsjahr_beginn = ${monat}`);
    await beginn(10);
    try {
      // 10.000 + 60.000 von Alster, 25.000 von Brücke, 1.000 von Deich im Oktober
      const jahr = await kunden();
      expect(jahr).toMatchObject({ zeitraum: { von: "2025-10-01", bis: "2026-09-30" }, umsatzNetto: 96_000 });
      await gleichDerSeite(jahr);
      // Im Oktober läuft schon das nächste Jahr, mit der einen Rechnung vom 20.12.
      expect(await kunden({}, "2026-10-05")).toMatchObject({ zeitraum: { von: "2026-10-01", bis: "2027-09-30" }, umsatzNetto: 15_000 });
      const quartal = await kunden({ zeitraum: "2026-Q1" });
      expect(quartal).toMatchObject({ zeitraum: { von: "2025-10-01", bis: "2025-12-31" }, umsatzNetto: 11_000 });
      await gleichDerSeite(quartal);
      const monat = await kunden({ zeitraum: "2025-12" });
      expect(monat).toMatchObject({ zeitraum: { von: "2025-12-01", bis: "2025-12-31" }, umsatzNetto: 10_000 });
      expect(monat.link).toContain("jahr=2026&zeitraum=m12");
      await gleichDerSeite(monat);
    } finally {
      await beginn(1);
    }
  });

  describe("über den Server", () => {
    const rpc = (token: string, method: string, params: Record<string, unknown> = {}) =>
      server.handleMcpRequest(
        new Request("http://localhost:3000/api/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );
    const aufruf = (token: string, args: Record<string, unknown> = {}) => rpc(token, "tools/call", { name: "kunden", arguments: args });
    const ergebnis = async (antwort: Response) => ((await antwort.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
    const neuesToken = async (scopes?: ("rechnungen:lesen" | "belege:lesen")[]) =>
      (await mcp.createMcpToken({ name: "Claude Code", days: 30, ...(scopes ? { scopes } : {}) }, new Date(), actor)).token;

    it("nur mit haben:lesen und solange der Inhaber hinter dem Token einer ist, sonst kommt kein Kunde heraus", async () => {
      const token = await neuesToken();
      const erlaubt = async () => expect((await ergebnis(await aufruf(token, { zeitraum: "2026" }))).content[0]!.text).toContain("Alster Reederei GmbH");
      const verweigert = async (mitToken: string, status: number) => {
        const antwort = await aufruf(mitToken, { zeitraum: "2026" });
        expect(antwort.status).toBe(status);
        expect(await antwort.text()).not.toContain("Alster");
      };
      await erlaubt();
      await verweigert(await neuesToken(["rechnungen:lesen", "belege:lesen"]), 403);
      // Ein Token einer anderen Installation kennt diese nicht
      await verweigert(`hb_${"x".repeat(43)}`, 401);
      // Rolle und letzten Inhaber schützt die Datenbank; hier zählt, was der Endpunkt daraus macht
      const konto = (rolle: string, gesperrt: string | null) =>
        ohneTrigger(sql, (tx) => tx`update "user" set role = ${rolle}, locked_at = ${gesperrt} where id = ${actor}`);
      try {
        for (const [rolle, gesperrt] of [
          ["vertrieb", null],
          ["steuerberatung", null],
          ["inhaber", "2026-07-01"],
        ] as const) {
          await konto(rolle, gesperrt);
          await verweigert(token, 401);
        }
      } finally {
        await konto("inhaber", null);
      }
      await erlaubt();
    });

    it("ist als lesend gekennzeichnet und lehnt ungültige Eingaben ab", async () => {
      const token = await neuesToken();
      const liste = (await (await rpc(token, "tools/list")).json()) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] } };
      expect(liste.result.tools.find((t) => t.name === "kunden")).toMatchObject({ annotations: { readOnlyHint: true } });
      for (const args of [
        { zeitraum: "" },
        { zeitraum: "2026-Q5" },
        { zeitraum: "2026-13" },
        { zeitraum: "2026-01-01" },
        { schwelle: 0 },
        { schwelle: 25 },
        { schwelle: 1.5 },
        { status: "inaktiv" },
        { limit: 0 },
        { limit: 201 },
        { offset: -1 },
      ]) {
        const r = await ergebnis(await aufruf(token, args));
        expect(r.isError, JSON.stringify(args)).toBe(true);
        expect(r.content[0]!.text, JSON.stringify(args)).toMatch(/Input validation error/);
      }
      const r = await ergebnis(await aufruf(token, { zeitraum: "1999" }));
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain("Zeitraum „1999“ ungültig");
    });
  });
});
