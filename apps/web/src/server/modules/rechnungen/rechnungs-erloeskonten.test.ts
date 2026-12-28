import { ACCOUNTS, elternkonto, type ErtragEltern, type Kontenrahmen } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, grundstand, ohneAbweichung, umgebung, type Zeile } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { neuerSatz } from "../auswertungen/test-neuer-satz.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

/*
 * Eigene Erlöskonten an der Rechnungsposition (#1281): Sie teilen nur das Erlöskonto auf. Voranmeldung, EÜR und jede andere
 * Zeile des Journals bleiben wie ohne sie, auch bei Zahlung, Korrektur, Storno und Schlussrechnung.
 */
describe.skipIf(!testDatabaseUrl)("Eigene Erlöskonten an Rechnungen (Postgres, #1281)", () => {
  const u = umgebung();
  const { zahle, voranmeldung } = neuerSatz(u);
  type Position = Zeile & { konto?: string };
  type Kopf = Partial<DraftInput> & { datum?: string };

  const NUMMERN = { SKR03: { workshops: "8410", buecher: "8302", beratung: "8415" }, SKR04: { workshops: "4410", buecher: "4302", beratung: "4415" } };

  async function konto(account: string, parentCategory: ErtragEltern) {
    const eigene = await import("../eigene-konten/index.ts");
    return eigene.createOwnAccount(actor, { account, name: `Erlöse ${account}`, parentCategory });
  }

  async function konten(kr: Kontenrahmen) {
    return {
      workshops: await konto(NUMMERN[kr].workshops, "erloese19"),
      beratung: await konto(NUMMERN[kr].beratung, "erloese19"),
      buecher: await konto(NUMMERN[kr].buecher, "erloese7"),
    };
  }

  const eingabe = (zeilen: Position[], { datum, ...kopf }: Kopf = {}): DraftInput => {
    const input = draftInput(u, zeilen, { datum });
    return { ...input, ...kopf, lines: input.lines.map((line, i) => ({ ...line, ownAccountId: zeilen[i]!.konto ?? null })) };
  };

  async function beleg(zeilen: Position[], kopf?: Kopf, correctsId?: string) {
    const draft = await u.invoices.createDraft(actor, eingabe(zeilen, kopf), correctsId ? { kind: "korrektur", correctsId } : {});
    return u.invoices.finalizeInvoice(actor, draft.id, kleinunternehmerStand, { nullsatz: true });
  }

  /** Haben minus Soll je Konto; `elternkonten` rechnet eigene Konten auf ihr eingebautes um */
  async function salden({ elternkonten = false, jeBuchung = false } = {}) {
    const rows = await u.sql<{ text: string; kr: Kontenrahmen; account: string; parent: string | null; code: string; betrag: number }[]>`
      select e.date::text || ' ' || e.description as text, e.kontenrahmen as kr, l.account, o.parent_category as parent, coalesce(l.tax_code, '') as code,
             sum(l.credit - l.debit)::int as betrag
        from journal_lines l join journal_entries e on e.id = l.entry_id
        left join own_accounts o on o.kontenrahmen = e.kontenrahmen and o.account = l.account
       group by 1, 2, 3, 4, 5`;
    const summen = new Map<string, number>();
    for (const r of rows) {
      const account = elternkonten ? elternkonto(r.kr, r.account, r.parent) : r.account;
      const key = jeBuchung ? `${r.text} ${account} ${r.code}` : account;
      summen.set(key, (summen.get(key) ?? 0) + r.betrag);
    }
    return Object.fromEntries([...summen].filter(([, betrag]) => betrag !== 0).sort(([a], [b]) => a.localeCompare(b)));
  }

  /** Ohne Kennungen, die in jedem Durchlauf neu sind; nach ihnen richtet sich auch die Reihenfolge gleicher Tage */
  function vergleichbar(wert: unknown): unknown {
    if (Array.isArray(wert)) return wert.map(vergleichbar).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (wert === null || typeof wert !== "object") return wert;
    return Object.fromEntries(Object.entries(wert).flatMap(([key, value]) => (key === "invoiceId" ? [] : [[key, vergleichbar(value)]])));
  }

  /** Was gemeldet und ausgewertet wird, dazu das Journal auf den eingebauten Konten */
  async function auswertungen(bilanz: boolean) {
    const monate = [9, 10, 11, 12].map((monat) => voranmeldung(monat));
    const euer = bilanz ? null : (await u.reports.euerForYear(2026)).einnahmen.map(({ key, amount }) => [key, amount]);
    const alles = { monate: await Promise.all(monate), euer, journal: await salden({ elternkonten: true, jeBuchung: true }) };
    return vergleichbar(alles);
  }

  const VARIANTEN = [
    { kontenrahmen: "SKR03", versteuerung: "soll" },
    { kontenrahmen: "SKR03", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll" },
    { kontenrahmen: "SKR04", versteuerung: "ist" },
    { kontenrahmen: "SKR04", versteuerung: "soll", rechtsform: "gmbh" },
  ] as const;

  it.each(VARIANTEN)("$kontenrahmen, $versteuerung, $rechtsform: eine Rechnung bucht jede Position auf ihr Konto", async (variante) => {
    await firma(u, variante);
    const { workshops, buecher } = await konten(u.kr);
    await beleg([
      { netto: 100_000, satz: 1900 },
      { netto: 50_000, satz: 1900, konto: workshops },
      { netto: 20_000, satz: 700, konto: buecher },
    ]);
    const a = ACCOUNTS[u.kr];
    expect(await salden()).toMatchObject({ [a.erloese[1900]]: 100_000, [NUMMERN[u.kr].workshops]: 50_000, [NUMMERN[u.kr].buecher]: 20_000 });
    expect(await salden()).not.toHaveProperty(a.erloese[700]);
    await ohneAbweichung(u);
  });

  type Konten = Partial<Awaited<ReturnType<typeof konten>>>;
  const ABLAEUFE: Record<string, (k: Konten) => Promise<unknown>> = {
    "Zahlung, Korrektur und Storno mit Gesamtrabatt": async (k) => {
      const discount = { kind: "prozent", value: 1_000 } as const;
      const positionen: Position[] = [
        { netto: 100_000, satz: 1900 },
        { netto: 50_001, satz: 1900, konto: k.workshops },
        { netto: 33_333, satz: 1900, konto: k.beratung },
        { netto: 20_000, satz: 700, konto: k.buecher },
      ];
      const erste = await beleg(positionen, { discount });
      await zahle(erste.id, 50_000, "2026-09-20");
      await beleg([{ netto: -10_000, satz: 1900, konto: k.workshops }], { datum: "2026-10-05" }, erste.id);
      await zahle(erste.id, 30_000, "2026-10-20");
      const zweite = await beleg(positionen, { discount, datum: "2026-10-02" });
      await beleg([{ netto: -10_000, satz: 1900, konto: k.beratung }], { datum: "2026-10-05" }, zweite.id);
      await u.invoices.cancelInvoice(actor, zweite.id, "2026-11-10");
    },
    "Schlussrechnung nach Anzahlung und Teilleistung, Korrektur und Storno": async (k) => {
      const abschlag = async (advanceType: "anzahlung" | "teilleistung", netto: number, datum: string) => {
        const leistung = advanceType === "anzahlung" ? { serviceFrom: null } : {};
        const { id, gross } = await beleg([{ netto, satz: 1900, ...(advanceType === "teilleistung" ? { konto: k.workshops } : {}) }], {
          variant: "abschlag",
          advanceType,
          datum,
          ...leistung,
        });
        await zahle(id, gross, datum);
        return id;
      };
      const deducts = [await abschlag("anzahlung", 30_000, "2026-09-05"), await abschlag("teilleistung", 20_000, "2026-09-10")];
      const schluss = await beleg(
        [
          { netto: 60_000, satz: 1900 },
          { netto: 40_000, satz: 1900, konto: k.workshops },
          { netto: 10_000, satz: 700, konto: k.buecher },
        ],
        { variant: "schluss", deducts, datum: "2026-10-01" },
      );
      await beleg([{ netto: -5_000, satz: 1900, konto: k.workshops }], { datum: "2026-10-15" }, schluss.id);
      await u.invoices.cancelInvoice(actor, schluss.id, "2026-11-10");
    },
  };

  describe.each(Object.keys(ABLAEUFE))("%s", (name) => {
    it.each(VARIANTEN)(
      "$kontenrahmen, $versteuerung, $rechtsform: Meldungen, EÜR und Journal wie ohne eigene Konten",
      async (variante) => {
        const bilanz = "rechtsform" in variante;
        await firma(u, variante);
        await ABLAEUFE[name]!({});
        const ohne = await auswertungen(bilanz);
        await grundstand(u);
        await firma(u, variante);
        const eigene = await konten(u.kr);
        await ABLAEUFE[name]!(eigene);
        expect(await auswertungen(bilanz)).toEqual(ohne);
        const [workshops] = await u.sql`select count(*)::int as n from journal_lines where account = ${NUMMERN[u.kr].workshops}`;
        expect(workshops!.n).toBeGreaterThan(0);
        await ohneAbweichung(u);
      },
      60_000,
    );
  });

  it.each(["SKR03", "SKR04"] as const)("%s: eine Teilzahlung rundet in der EÜR wie ohne eigenes Konto", async (kontenrahmen) => {
    const teilzahlung = async (k: Konten) => {
      const { id } = await beleg([
        { netto: 1_000, satz: 1900 },
        { netto: 1_000, satz: 1900, konto: k.workshops },
        { netto: 1_500, satz: 0 },
      ]);
      await zahle(id, 1_002, "2026-09-20");
      return (await u.reports.euerForYear(2026)).einnahmen.map(({ key, amount }) => [key, amount]);
    };
    await firma(u, { kontenrahmen, versteuerung: "soll" });
    const ohne = await teilzahlung({});
    await grundstand(u);
    await firma(u, { kontenrahmen, versteuerung: "soll" });
    expect(await teilzahlung(await konten(kontenrahmen))).toEqual(ohne);
  });

  it("nach dem Storno steht jedes Erlöskonto auf null, auch nach einem Wechsel des Kontenrahmens auf dem Elternkonto", async () => {
    const { workshops } = await konten("SKR03");
    const zeilen: Position[] = [
      { netto: 100_000, satz: 1900 },
      { netto: 50_000, satz: 1900, konto: workshops },
    ];
    const erste = await beleg(zeilen, { datum: "2025-11-01" });
    await u.invoices.cancelInvoice(actor, erste.id, "2025-11-10");
    expect(await salden()).toEqual({});
    const zweite = await beleg(zeilen, { datum: "2025-12-01" });
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await u.invoices.cancelInvoice(actor, zweite.id, "2026-01-10");
    expect(await salden()).toMatchObject({ "8400": 100_000, "8410": 50_000, "4400": -150_000 });
  });

  it("Kleinunternehmer: bucht auf ein eigenes Konto auf einer Nummer ohne Funktion", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist", kleinunternehmer: true });
    const eigenes = await konto("8051", "erloeseKleinunternehmer");
    await beleg([{ netto: 10_000, satz: 0, konto: eigenes }], { taxTreatment: "kleinunternehmer" });
    expect(await salden()).toMatchObject({ "8051": 10_000 });
  });

  it("Steuerfreie Leistung: bucht auf das eigene Konto und zählt in Kennzahl 48", async () => {
    const eigenes = await konto("8110", "erloeseSteuerfrei");
    const taxDetails: DraftInput["taxDetails"] = { exemption: { number: "21", letter: "a" }, ancillary: null, foreignPlace: null, assetDisposal: false };
    await beleg([{ netto: 20_000, satz: 0, konto: eigenes }], { taxTreatment: "steuerfrei", exemptionReason: "Unterricht", taxDetails });
    expect(await salden()).toMatchObject({ "8110": 20_000 });
    expect((await voranmeldung(9)).kz48).toBe(20_000);
  });

  it("Ersatz und Kopie übernehmen das Konto; an der Kopie fällt ein archiviertes weg", async () => {
    const { workshops, beratung } = await konten("SKR03");
    const { setOwnAccountArchived, deleteOwnAccount } = await import("../eigene-konten/index.ts");
    const original = await beleg([
      { netto: 10_000, satz: 1900, konto: workshops },
      { netto: 20_000, satz: 1900, konto: beratung },
    ]);
    await expect(deleteOwnAccount(actor, workshops)).rejects.toThrow("steht an einer Rechnungsposition");
    await setOwnAccountArchived(actor, workshops, true);
    await u.invoices.cancelInvoice(actor, original.id, "2026-09-02");
    const ersatz = await u.invoices.copyInvoice(actor, original.id, "2026-09-02", { replacement: true });
    const kopie = await u.invoices.copyInvoice(actor, original.id, "2026-09-02");
    const kontenVon = async (id: string) => (await u.invoices.getInvoice(id))!.lines.map((line) => line.ownAccountId);
    expect(await kontenVon(ersatz.id)).toEqual([workshops, beratung]);
    expect(await kontenVon(kopie.id)).toEqual([null, beratung]);
    // Ohne die Zuordnung stünde der Erlös nach dem Austausch auf einem anderen Konto
    const ohneKonto = {
      ...eingabe(
        [
          { netto: 10_000, satz: 1900 },
          { netto: 20_000, satz: 1900 },
        ],
        { datum: "2026-09-02" },
      ),
      serviceFrom: original.serviceFrom,
      replacesInvoiceId: original.id,
    };
    await u.invoices.updateDraft(actor, ersatz.id, ohneKonto);
    await expect(u.invoices.finalizeInvoice(actor, ersatz.id, kleinunternehmerStand)).rejects.toThrow("Die Erlöse je Kostenstelle und Erlöskonto müssen");
  });

  it("ein archiviertes Konto bleibt am gespeicherten Entwurf, neu wählen lässt es sich nicht", async () => {
    const { workshops } = await konten("SKR03");
    const { setOwnAccountArchived } = await import("../eigene-konten/index.ts");
    const zeilen: Position[] = [{ netto: 10_000, satz: 1900, konto: workshops }];
    const draft = await u.invoices.createDraft(actor, eingabe(zeilen));
    await setOwnAccountArchived(actor, workshops, true);
    await u.invoices.updateDraft(actor, draft.id, eingabe(zeilen));
    await expect(u.invoices.createDraft(actor, eingabe(zeilen))).rejects.toThrow(
      "Position 1: Das Konto 8410 ist archiviert oder gehört zu einem anderen Kontenrahmen.",
    );
  });

  it("lehnt ein Konto ab, das nicht zur Umsatzsteuer der Position passt", async () => {
    const { workshops, buecher } = await konten("SKR03");
    const ablehnung = (zeile: Position, kopf?: Kopf) => expect(u.invoices.createDraft(actor, eingabe([zeile], kopf))).rejects;
    await ablehnung({ netto: 10_000, satz: 700, konto: workshops }).toThrow(
      "Position 1: Das Konto 8410 passt nicht zur Umsatzsteuer der Position. Hier passt nur ein Konto unter „Erlöse 7 % USt“.",
    );
    await ablehnung({ netto: 10_000, satz: 1900, konto: buecher }).toThrow("Hier passt nur ein Konto unter „Erlöse 19 % USt“.");
    await ablehnung({ netto: 10_000, satz: 0, konto: workshops }, { taxTreatment: "reverse_charge", contactId: u.euContactId }).toThrow(
      "Für diese Steuerbehandlung gibt es keine eigenen Erlöskonten.",
    );
    await ablehnung({ netto: 10_000, satz: 1900, konto: workshops }, { variant: "abschlag", advanceType: "anzahlung" }).toThrow(
      "wählst du an den Leistungspositionen der Schlussrechnung",
    );
    const taxDetails = { exemption: null, ancillary: null, foreignPlace: null, assetDisposal: true };
    await ablehnung({ netto: 10_000, satz: 1900, konto: workshops }, { taxDetails }).toThrow(
      "Ein Verkauf aus dem Anlagevermögen bucht auf die Konten der Anlage",
    );
  });
});
