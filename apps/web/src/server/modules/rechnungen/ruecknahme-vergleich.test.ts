import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";

/** Falsch übernommen, zurückgenommen, richtig übernommen: Jede Auswertung zeigt dasselbe wie gleich richtig übernommen (#3969) */
describe.skipIf(!testDatabaseUrl)("Auswertungen nach zurückgenommener Übernahme (Postgres)", () => {
  // biome-ignore lint/suspicious/noExplicitAny: Module erst nach setupTestDb geladen, quer durch die Auswertungen
  const m: Record<string, any> = {};
  let sql: postgres.Sql;
  const actor = "test-user";
  const pdf = new TextEncoder().encode("%PDF-1.7\n% Original\n");
  const heute = "2026-12-31";
  beforeAll(async () => {
    sql = await setupTestDb();
    m.r = await import("./index.ts");
    m.rueck = await import("./fremdrechnung-ruecknahme.ts");
    m.contacts = await import("../stammdaten/contacts.ts");
    m.a = await import("../auswertungen/index.ts");
    m.opos = await import("../auswertungen/opos-abgleich.ts");
    m.u = await import("../umsatzsteuer/index.ts");
    m.bank = await import("../bank/index.ts");
    m.l = await import("../liquiditaet/index.ts");
    m.j = await import("../jahreserklaerung/index.ts");
    m.v = await import("../vollstaendigkeit/index.ts");
    m.zmj = await import("../umsatzsteuer/zm.ts");
    m.uq = await import("../umsatzsteuer/ustid-pruefung.ts");
    m.eu = await import("./eu-schwelle.ts");
    m.search = await import("./search.ts");
    m.rest = await import("../jahreserklaerung/restlaufzeiten.ts");
    m.abgl = await import("../auswertungen/abgleich.ts");
    m.vert = await import("../auswertungen/vertipptes-jahr.ts");
    m.dun = await import("./dunning.ts");
    m.historie = await import("../archiv/kontakt-historie.ts");
    m.choices = await import("../stammdaten/contact-choices.ts");
  }, 60_000);
  afterAll(async () => {
    await sql?.end();
  });

  const falle: { name: string; rechtsform: string; rahmen: string; art: string; land?: string; ustId?: string; over: Record<string, unknown>; ku?: boolean }[] =
    [
      { name: "ist regulär", rechtsform: "einzelunternehmen", rahmen: "SKR03", art: "ist", over: {} },
      {
        name: "soll, Leistung im Folgemonat",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR04",
        art: "soll",
        over: { serviceFrom: "2026-10-05", serviceTo: "2026-10-05" },
      },
      {
        name: "soll, zwei Sätze",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR03",
        art: "soll",
        over: {
          taxes: [
            { rate: 1900, net: 10_000, tax: 1_900 },
            { rate: 700, net: 5_000, tax: 350 },
          ],
        },
      },
      { name: "GmbH, Leistung im Folgejahr", rechtsform: "gmbh", rahmen: "SKR04", art: "soll", over: { serviceFrom: "2027-01-05", serviceTo: "2027-01-05" } },
      {
        name: "ig Lieferung",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR03",
        art: "ist",
        land: "AT",
        ustId: "ATU12345678",
        over: { taxTreatment: "ig_lieferung", serviceFrom: "2026-08-13", serviceTo: "2026-08-13", taxes: [{ rate: 0, net: 40_000, tax: 0 }] },
      },
      {
        name: "Reverse Charge",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR04",
        art: "soll",
        land: "AT",
        ustId: "ATU12345678",
        over: { taxTreatment: "reverse_charge", serviceFrom: "2026-09-13", serviceTo: "2026-09-13", taxes: [{ rate: 0, net: 40_000, tax: 0 }] },
      },
      {
        name: "EU-Privatkunde",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR03",
        art: "ist",
        land: "AT",
        over: { serviceFrom: "2026-09-13", serviceTo: "2026-09-13" },
      },
      {
        name: "Kleinunternehmer",
        rechtsform: "einzelunternehmen",
        rahmen: "SKR03",
        art: "ist",
        ku: true,
        over: { taxTreatment: "kleinunternehmer", taxes: [{ rate: 0, net: 10_000, tax: 0 }] },
      },
    ];

  async function company(f: (typeof falle)[number]) {
    await leeren(sql)`truncate invoice_withdrawals, seals, write_offs, allocations, cash_entries, bank_transactions, bank_imports, bank_accounts, journal_lines,
      journal_entries, invoice_lines, invoices, invoice_number_counters, contact_versions, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, telefon, steuernummer, ust_id, bundesland, iban, versteuerung, kontenrahmen,
                                   payment_term_days, skonto, rechtsform, kleinunternehmer)
      values (1, 'Testfirma', 'Musterstraße 1', '93047', 'Regensburg', 'rechnung@example.com', '+49 941 1', '198/113/10010',
              'DE123456789', 'BY', 'DE89370400440532013000', ${f.art}, ${f.rahmen}, 14, '[]'::jsonb, ${f.rechtsform}, ${f.ku ?? false})`;
  }
  const kunde = async (name: string, f: (typeof falle)[number]) =>
    (
      await m.contacts.createContact(actor, {
        kundennummer: "",
        name,
        strasse: "Marktplatz 3",
        plz: f.land ? "1010" : "93047",
        ort: f.land ? "Wien" : "Regensburg",
        land: f.land ?? "DE",
        email: "",
        ustId: f.ustId ?? "",
        iban: "",
        leitwegId: "",
        defaultFormat: null,
      })
    ).id as string;
  const adopt = (contactId: string, over: Record<string, unknown>) =>
    m.r.adoptForeignInvoice(
      actor,
      { number: "EX-17", issueDate: "2026-09-25", dueDate: "2026-10-09", contactId, taxes: [{ rate: 1900, net: 10_000, tax: 1_900 }], ...over },
      pdf,
      kleinunternehmerStand,
    );

  async function bild(ids: Record<string, string>) {
    const jahr = { von: "2026-01-01", bis: "2026-12-31" };
    const monat = (month: number) => ({ year: 2026, month });
    const q: Record<string, () => unknown> = {
      salden: () =>
        sql`select account, date_trunc('month', e.date)::date::text as m, sum(debit - credit)::int as s from journal_lines l join journal_entries e on e.id = l.entry_id group by 1, 2 having sum(debit - credit) <> 0 order by 1, 2`,
      kennzahlen8: () => m.u.computeVatFigures(monat(8)),
      kennzahlen9: () => m.u.computeVatFigures(monat(9)),
      kennzahlen10: () => m.u.computeVatFigures(monat(10)),
      zm3: () => m.zmj.zmOverview({ year: 2026, month: 43 }),
      zmZeitraeume: () => m.zmj.zmZeitraeume(),
      euer: () => m.a.euerForYear(2026),
      bwa: () => m.a.bwaBericht(jahr, "vorjahr", undefined, heute),
      offene: () => m.a.openPositions(heute),
      offeneStichtag: () => m.a.openPositions(heute, { bis: "2026-09-30" }),
      kunden: () => m.a.kundenBericht(jahr, heute),
      umsatzMonat: () => m.a.umsatzImMonat("2026-09"),
      gesamtumsatz: () => m.a.gesamtumsatzForYear(2026),
      abgleich: () => m.abgl.abgleichAll(heute),
      opos: () => m.opos.oposAbgleich("2026-12-31"),
      kleinunternehmer: () => m.a.kleinunternehmerStand(heute, null),
      bankOffen: () => m.bank.openItems(),
      rechnungsListe: async () => (await m.r.listInvoices(heute)).filter((i: { id: string }) => i.id !== ids.falsch),
      uebersicht: async () => {
        const s = await m.r.invoiceSummary(heute);
        return { ...s, recent: s.recent.filter((i: { id: string }) => i.id !== ids.falsch) };
      },
      ueberfaellig: () => m.dun.overdueInvoices(heute),
      restlaufzeit: () => m.rest.restlaufzeitenAnsicht(2026),
      kontakt: async () => (await m.historie.contactHistory(ids.kunde, heute)).sales.years,
      euSchwelle: () => m.eu.euSchwellenStand(2026),
      vertippt: () => m.vert.vertipptesJahrHinweis(false),
    };
    const out: Record<string, string> = {};
    for (const [name, lesen] of Object.entries(q)) {
      const wert = await Promise.resolve()
        .then(lesen)
        .catch((e: Error) => `FEHLER ${e.message}`);
      let text =
        JSON.stringify(wert, (_, v) => (v instanceof Map ? [...v] : v instanceof Set ? [...v] : typeof v === "bigint" ? String(v) : v), 1) ?? "undefined";
      for (const [k, id] of Object.entries(ids)) text = text.replaceAll(id, k === "falsch" ? "<FALSCH>" : `<${k}>`);
      out[name] = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/g, "<uuid>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<zeit>");
    }
    return out;
  }

  it.each(falle)(
    "$name",
    async (f) => {
      await company(f);
      const k1 = await kunde("Richtig", f);
      await kunde("Falsch", f);
      const r1 = await adopt(k1, f.over);
      const soll = await bild({ kunde: k1, rechnung: r1.id });
      await company(f);
      const k2 = await kunde("Richtig", f);
      const w = await kunde("Falsch", f);
      const falsch = await adopt(w, f.over);
      await m.rueck.withdrawForeignInvoice(actor, falsch.id);
      const r2 = await adopt(k2, f.over);
      const ist = await bild({ kunde: k2, rechnung: r2.id, falsch: falsch.id });
      // Eine Auswertung, die gar nicht rechnet, vergliche zwei gleiche Fehler
      expect(Object.keys(soll).filter((n) => soll[n] === "undefined" || soll[n]!.startsWith('"FEHLER'))).toEqual([]);
      for (const name of Object.keys(soll)) expect.soft(ist[name], name).toBe(soll[name]);
    },
    30_000,
  );
});
