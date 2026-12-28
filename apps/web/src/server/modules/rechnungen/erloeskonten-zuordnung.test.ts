import { ACCOUNTS, elternkonto, type ErtragEltern, kontoImKontenrahmen, type Kontenrahmen } from "@haben/core";
import { describe, expect, it } from "vitest";
import { testDatabaseUrl } from "../../test-db.ts";
import { actor, draftInput, firma, umgebung, type Zeile } from "../auswertungen/test-korrektur-ausbuchung.ts";
import { neuerSatz } from "../auswertungen/test-neuer-satz.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import type { DraftInput } from "./draft-schema.ts";

/*
 * Eigene Erlöskonten (#1281) zusammen mit Kostenstellen, nach einem Wechsel des Kontenrahmens und über die REST-API, die keine
 * Konten kennt. Beträge und Meldungen: rechnungs-erloeskonten.test.ts.
 */
describe.skipIf(!testDatabaseUrl)("Zuordnung eigener Erlöskonten (Postgres, #1281)", () => {
  const u = umgebung();
  const { zahle } = neuerSatz(u);
  type Position = Zeile & { konto?: string | undefined; kost1?: string };
  type Kopf = Partial<DraftInput> & { datum?: string };

  const konto = async (account: string, parentCategory: ErtragEltern) =>
    (await import("../eigene-konten/index.ts")).createOwnAccount(actor, { account, name: `Erlöse ${account}`, parentCategory });

  async function kost1(code: string) {
    const [vorhanden] = await u.sql<{ id: string }[]>`select id from cost_centers where dimension = 'kost1' and code = ${code}`;
    const { createCostCenter } = await import("../kostenstellen/index.ts");
    return vorhanden?.id ?? createCostCenter(actor, { dimension: "kost1", code, name: code });
  }

  async function eingabe(zeilen: Position[], { datum, ...kopf }: Kopf = {}): Promise<DraftInput> {
    const input = draftInput(u, zeilen, { datum });
    const lines: DraftInput["lines"] = [];
    for (const [i, zeile] of zeilen.entries()) {
      lines.push({ ...input.lines[i]!, ownAccountId: zeile.konto ?? null, kost1Id: zeile.kost1 ? await kost1(zeile.kost1) : null });
    }
    return { ...input, ...kopf, lines };
  }

  /** Wie über die REST-API: ohne Angabe zu Konto und Kostenstelle */
  async function apiEingabe(zeilen: Position[], kopf?: Kopf): Promise<DraftInput> {
    const { lines, ...rest } = await eingabe(zeilen, kopf);
    return { ...rest, lines: lines.map(({ ownAccountId: _konto, kost1Id: _kost1, kost2Id: _kost2, ...line }) => line) };
  }

  const festschreiben = (id: string) => u.invoices.finalizeInvoice(actor, id, kleinunternehmerStand, { nullsatz: true });
  const beleg = async (zeilen: Position[], kopf?: Kopf) => festschreiben((await u.invoices.createDraft(actor, await eingabe(zeilen, kopf))).id);
  const kontenVon = async (id: string) => (await u.invoices.getInvoice(id))!.lines.map((line) => line.ownAccountId);

  /** Haben minus Soll je Konto und KOST1; `nach` rechnet eigene Konten auf ihr eingebautes in diesem Kontenrahmen um */
  async function salden(nach?: Kontenrahmen) {
    const rows = await u.sql<{ kr: Kontenrahmen; account: string; parent: string | null; kost1: string; betrag: number }[]>`
      select e.kontenrahmen as kr, l.account, o.parent_category as parent, coalesce(l.kost1, '-') as kost1, (l.credit - l.debit)::int as betrag
        from journal_lines l join journal_entries e on e.id = l.entry_id
        left join own_accounts o on o.kontenrahmen = e.kontenrahmen and o.account = l.account`;
    const summen = new Map<string, number>();
    for (const { kr, account, parent, kost1: code, betrag } of rows) {
      const eltern = elternkonto(kr, account, parent);
      const key = `${nach ? (kontoImKontenrahmen(kr, nach, eltern) ?? eltern) : account} ${code}`;
      summen.set(key, (summen.get(key) ?? 0) + betrag);
    }
    return Object.fromEntries([...summen].filter(([, betrag]) => betrag !== 0));
  }

  it("Storno nach einem Wechsel des Kontenrahmens: mit Gesamtrabatt steht jede Kostenstelle auf null", async () => {
    const eigenes = await konto("8410", "erloese19");
    const { id } = await beleg(
      [
        { netto: 19_950, satz: 1900, konto: eigenes, kost1: "PV" },
        { netto: 53_150, satz: 1900, konto: eigenes, kost1: "LEHRE" },
        { netto: 46_150, satz: 1900, kost1: "PV" },
      ],
      { datum: "2025-12-01", discount: { kind: "prozent", value: 300 } },
    );
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await u.invoices.cancelInvoice(actor, id, "2026-01-10");
    expect(await salden("SKR04")).toEqual({});
  });

  it.each([true, false])("Ersatzrechnung nach einem Wechsel des Kontenrahmens, Konto mitgegeben: %s", async (mitKonto) => {
    const eigenes = await konto("8410", "erloese19");
    const zeilen = (konto?: string): Position[] => [
      { netto: 19_950, satz: 1900, konto, kost1: "PV" },
      { netto: 46_150, satz: 1900, kost1: "PV" },
    ];
    const original = await beleg(zeilen(eigenes), { datum: "2025-12-01" });
    await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    await u.invoices.cancelInvoice(actor, original.id, "2026-01-10");
    const kopf: Kopf = { datum: "2026-01-10", serviceFrom: original.serviceFrom, replacesInvoiceId: original.id };
    await beleg(zeilen(mitKonto ? eigenes : undefined), kopf);
    expect(await salden("SKR04")).toMatchObject({ "4400 PV": 66_100 });
  });

  it.each([false, true])("Teilleistung auf dem eigenen Konto, Schlussrechnung auf dem Standardkonto, Kontenrahmen gewechselt: %s", async (gewechselt) => {
    const teil = await beleg([{ netto: 20_000, satz: 1900, konto: await konto("8410", "erloese19"), kost1: "PV" }], {
      variant: "abschlag",
      advanceType: "teilleistung",
      datum: "2025-12-01",
    });
    if (gewechselt) await firma(u, { kontenrahmen: "SKR04", versteuerung: "soll" });
    const zeilen = [
      { netto: 40_000, satz: 1900 as const, kost1: "PV" },
      { netto: 30_000, satz: 1900 as const, kost1: "LEHRE" },
    ];
    const schluss = await beleg(zeilen, { variant: "schluss", deducts: [teil.id], datum: gewechselt ? "2026-01-10" : "2025-12-20" });
    expect(await salden("SKR04")).toMatchObject({ "4400 PV": 40_000, "4400 LEHRE": 30_000 });
    await u.invoices.cancelInvoice(actor, schluss.id, "2026-01-20");
    const nachStorno = await salden("SKR04");
    expect(nachStorno).toMatchObject({ "4400 PV": 20_000 });
    expect(nachStorno).not.toHaveProperty("4400 LEHRE");
  });

  it("Zahlung bei Ist: die Steuer folgt der Kostenstelle auch auf dem eigenen Konto", async () => {
    await firma(u, { kontenrahmen: "SKR03", versteuerung: "ist" });
    const { id } = await beleg([
      { netto: 10_000, satz: 1900, konto: await konto("8410", "erloese19"), kost1: "PV" },
      { netto: 5_000, satz: 1900 },
    ]);
    await zahle(id, 17_850, "2026-10-01");
    expect(await salden()).toMatchObject({ [`${ACCOUNTS.SKR03.ust[1900]} PV`]: 1_900, [`${ACCOUNTS.SKR03.ust[1900]} -`]: 950 });
  });

  it("gebuchte Erlöse auf eigenen Konten zählen wie auf dem eingebauten", async () => {
    const { id } = await beleg([
      { netto: 10_000, satz: 1900, konto: await konto("8410", "erloese19"), kost1: "PV" },
      { netto: 5_000, satz: 1900, kost1: "PV" },
    ]);
    const { db } = await import("../../db/index.ts");
    const { erloesKennung, gebuchteErloese } = await import("./erloese-wie-gebucht.ts");
    expect(await gebuchteErloese(db, id)).toEqual([erloesKennung([{ taxRate: 1900, net: 15_000, kost1: "PV" }])]);
  });

  it("eine Schlussrechnung fasst ihre Restkorrektur nicht zusammen, wenn ein eigenes Konto verloren ginge", async () => {
    const teil = await beleg([{ netto: 2_000, satz: 1900 }], { variant: "abschlag", advanceType: "teilleistung", datum: "2026-09-02" });
    const kopf: Kopf = { variant: "schluss", deducts: [teil.id], datum: "2026-09-03" };
    const schluss = await beleg([{ netto: 10_000, satz: 1900, konto: await konto("8410", "erloese19") }], kopf);
    const { correctionDetails } = await import("./correction-remainder.ts");
    expect((await correctionDetails(schluss)).correctionRemainder?.problem).toMatch(/eigene Erlöskonten verloren/);
  });

  describe("REST-API", () => {
    it("eine Ersatzrechnung bekommt das Konto der ersetzten, ohne den Bezug entfällt es", async () => {
      const eigenes = await konto("8410", "erloese19");
      const original = await beleg([{ netto: 10_000, satz: 1900, konto: eigenes }]);
      await u.invoices.cancelInvoice(actor, original.id, "2026-09-02");
      const api = await apiEingabe([{ netto: 10_000, satz: 1900 }], { datum: "2026-09-02", serviceFrom: original.serviceFrom });
      const { id } = await u.invoices.createDraft(actor, { ...api, replacesInvoiceId: original.id });
      expect(await kontenVon(id)).toEqual([eigenes]);
      await u.invoices.updateDraft(actor, id, { ...api, replacesInvoiceId: null }, undefined, "beibehalten");
      expect(await kontenVon(id)).toEqual([null]);
    });

    it("in einer Ersatzrechnung mit geteilten oder vertauschten Positionen folgt das Konto dem Steuersatz", async () => {
      const [eigenes19, eigenes7] = [await konto("8410", "erloese19"), await konto("8302", "erloese7")];
      const original = await beleg([
        { netto: 10_000, satz: 1900, konto: eigenes19 },
        { netto: 6_000, satz: 700, konto: eigenes7 },
      ]);
      await u.invoices.cancelInvoice(actor, original.id, "2026-09-02");
      const zeilen: Position[] = [
        { netto: 4_000, satz: 700 },
        { netto: 10_000, satz: 1900 },
        { netto: 2_000, satz: 700 },
      ];
      const api = await apiEingabe(zeilen, { datum: "2026-09-02", serviceFrom: original.serviceFrom });
      const { id } = await u.invoices.createDraft(actor, { ...api, replacesInvoiceId: original.id });
      expect(await kontenVon(id)).toEqual([eigenes7, eigenes19, eigenes7]);
      await festschreiben(id);
      expect(await salden()).toMatchObject({ "8410 -": 10_000, "8302 -": 6_000 });
    });

    it("neue Positionen lehnt ein Entwurf mit eigenem Konto ab", async () => {
      const { id } = await u.invoices.createDraft(actor, await eingabe([{ netto: 10_000, satz: 1900, konto: await konto("8410", "erloese19") }]));
      const neu = await apiEingabe([{ netto: 20_000, satz: 1900 }]);
      await expect(u.invoices.updateDraft(actor, id, neu, undefined, "ersetzen")).rejects.toThrow("eigenen Erlöskonten");
    });
  });

  it("Speichern prüft das Konto gegen den neuen Steuersatz", async () => {
    const eigenes = await konto("8410", "erloese19");
    const { id } = await u.invoices.createDraft(actor, await eingabe([{ netto: 10_000, satz: 1900, konto: eigenes }]));
    await expect(u.invoices.updateDraft(actor, id, await eingabe([{ netto: 10_000, satz: 700, konto: eigenes }]))).rejects.toThrow(
      "passt nicht zur Umsatzsteuer",
    );
  });

  it("eine manuelle Buchung auf ein eigenes Erlöskonto lehnt der Server ab wie auf dem eingebauten", async () => {
    await konto("8410", "erloese19");
    const { createManualEntry } = await import("../buchhaltung/index.ts");
    const buche = (account: string) => {
      const lines = [
        { account: "1890", debit: 100, credit: 0 },
        { account, debit: 0, credit: 100 },
      ];
      return createManualEntry(actor, { date: "2026-10-01", description: "Test", lines }, "2026-12-01");
    };
    for (const account of ["8400", "8410"]) await expect(buche(account)).rejects.toThrow("Rechnungen");
  });
});
