import { csvDecimal, datumDeutsch, horizontEnde, zeitraumImDateinamen } from "@haben/core";
import { companyFilename } from "@haben/dokumente";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LeseAnfrage } from "../../lese-route.ts";
import { kleinunternehmerStand } from "../auswertungen/test-umsatz-stand.ts";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { today } from "../../today.ts";
import { ACTOR, firma, kunde } from "./test-liquiditaet.ts";

/*
 * Export der Liquiditätsvorschau und des Rückblicks (#2539) gegen Postgres: CSV und PDF aus denselben Daten wie die Seite,
 * Summen wie auf der Seite, Dateiname mit Firma (#2535), die Routen wie die Steuerberatung sie abruft (lese-route.ts).
 * Alle Daten sind erfunden.
 */

vi.mock("../../rollen.ts", () => ({ pruefeZugriff: async () => ({ id: "stb", name: "Kanzlei", email: "k@example.de", role: "steuerberatung" }) }));

describe.skipIf(!testDatabaseUrl)("Export der Liquidität (Postgres, #2539)", () => {
  let sql: postgres.Sql;
  let liquiditaet: typeof import("./index.ts");
  let exportModul: typeof import("./export.ts");
  let invoices: typeof import("../rechnungen/index.ts");
  let contacts: typeof import("../stammdaten/contacts.ts");

  beforeAll(async () => {
    sql = await setupTestDb();
    liquiditaet = await import("./index.ts");
    exportModul = await import("./export.ts");
    invoices = await import("../rechnungen/index.ts");
    contacts = await import("../stammdaten/contacts.ts");
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await firma(sql, { kontenrahmen: "SKR03", versteuerung: "ist" });
    await leeren(sql)`truncate liquidity_snapshots`;
    await leeren(sql)`truncate liquidity_plan_items`;
  });

  let nr = 0;
  const pruefsumme = () => String(++nr).padStart(64, "0");

  async function auszug(kontoId: string, von: string | null, bis: string, anfang: number | null, ende: number | null) {
    const [row] = await sql<{ id: string }[]>`
      insert into bank_imports (bank_account_id, filename, sha256, format, period_from, period_to, opening_balance, closing_balance, added, skipped)
      values (${kontoId}, 'auszug.xml', ${pruefsumme()}, 'camt', ${von}, ${bis}, ${anfang}, ${ende}, 1, 0) returning id`;
    return row!.id;
  }

  async function konto(name: string, saldo: number) {
    const [row] = await sql<
      { id: string }[]
    >`insert into bank_accounts (name, purpose, iban) values (${name}, 'geschaeft', 'DE02100100100006820101') returning id`;
    return { id: row!.id, importId: await auszug(row!.id, "2026-11-01", "2026-11-15", null, saldo) };
  }

  async function umsatz(k: { id: string; importId: string }, datum: string, betrag: number, zweck = "Umsatz") {
    await sql`insert into bank_transactions (bank_account_id, import_id, booking_date, amount, purpose, dedup_hash)
      values (${k.id}, ${k.importId}, ${datum}, ${betrag}, ${zweck}, ${pruefsumme()})`;
  }

  /** Miete 5.000 € ohne Steuer per Bank je Monat ab 01.12.2026 */
  const miete = () => sql`insert into recurring_documents (name, status, supplier_name, payment, amounts, tax_shown, kleinbetrag,
      recurrence, anchor_day, start_date, next_date, due_days, sha256, filename, mime_type, size)
    values ('Miete', 'aktiv', 'Vermieter Muster', 'bank', ${JSON.stringify([{ taxRate: 0, net: 500_000, tax: 0, category: "miete" }])}::jsonb,
            false, false, 'P1M', 1, '2026-01-01', '2026-12-01', 0, ${"b".repeat(64)}, 'vertrag.pdf', 'application/pdf', 1)`;

  /** 1.190 € brutto, Leistung und Rechnung am 16.11., fällig am 30.11.2026 */
  async function rechnung(contactId: string) {
    const draft = await invoices.createDraft(ACTOR, {
      contactId,
      issueDate: "2026-11-16",
      serviceFrom: null,
      serviceTo: null,
      paymentTermDays: 14,
      format: "zugferd",
      note: "",
      lines: [{ description: "Beratung", quantity: 1000, unit: "Std." as const, unitPrice: 100_000, taxRate: 1900 as const }],
    });
    return invoices.finalizeInvoice(ACTOR, draft.id, kleinunternehmerStand);
  }

  /** Breite der ersten Seite in Punkt, aus der MediaBox im PDF */
  async function seitenbreite(antwort: Response) {
    const text = new TextDecoder("latin1").decode(await antwort.arrayBuffer());
    return Math.round(Number(/\/MediaBox \[0 0 ([\d.]+) /.exec(text)?.[1]));
  }

  it("Vorschau als CSV: Kopf mit Firma, Horizont und Stand, Summen wie die Seite, Posten und Hinweise", async () => {
    await konto("Giro", 1_000_000);
    await miete();
    const heute = "2026-12-10";
    const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w", ueberfaellige: true, skonto: false }, "csv", heute);
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.filename).toBe("Liquiditätsvorschau-2026-12-10-bis-2027-01-06-Testfirma.csv");
    const text = datei.csv;
    expect(text).toContain("Firma;Testfirma");
    expect(text).toContain("Horizont;4 Wochen (10.12.2026–06.01.2027)");
    expect(text).toContain("Szenario;keins");
    expect(text).toContain('Annahmen;"überfällige Forderungen eingerechnet; Verbindlichkeiten zur Fälligkeit; Zahlungsverhalten eingerechnet"');
    // Die Summen stimmen mit der Seite überein: dieselbe Vorschau, die der Loader der Seite rechnet
    const { vorschau } = await liquiditaet.liquiditaetsvorschau(heute, "4w", {});
    expect(text).toContain(
      `Gesamt;${csvDecimal(vorschau.start)};${csvDecimal(vorschau.eingaenge)};${csvDecimal(-vorschau.ausgaenge)};${csvDecimal(vorschau.ende)}`,
    );
    expect(text).toContain("Datum;Posten;Quelle;Sicherheit;Betrag (EUR)");
    // Die Posten-Zeile der Miete: ihre Quelle als Text der Seite, der Betrag als Ausgang negativ
    const zeilen = text.split("\r\n");
    const mietZeile = zeilen.slice(zeilen.findIndex((z) => z.startsWith("Datum;Posten"))).find((z) => z.includes("Miete"));
    expect(mietZeile).toContain(";Dauerbeleg;");
    expect(mietZeile).toContain("erwartet, überfällig (fällig 01.12.2026)");
    expect(mietZeile?.endsWith(`;${csvDecimal(-500_000)}`)).toBe(true);
    // Die Woche mit der Miete weist ihre Ausgänge negativ aus, wie die Seite
    const wochen = zeilen.slice(
      zeilen.findIndex((z) => z.startsWith("Woche;")) + 1,
      zeilen.findIndex((z) => z.startsWith("Gesamt;")),
    );
    expect(wochen[0]!.split(";")[3]).toBe(csvDecimal(-500_000));
    expect(text).toContain("Hinweise");
  });

  it("Vorschau mit Skonto-Termin und ohne Zahlungsverhalten: der Kopf nennt beide Schalter", async () => {
    await konto("Giro", 1_000_000);
    await sql`update company set liquiditaet_zahlungsverhalten = false`;
    try {
      const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w", skonto: true }, "csv", "2026-12-10");
      if (datei.format !== "csv") throw new Error("CSV erwartet");
      expect(datei.csv).toContain('Annahmen;"überfällige Forderungen eingerechnet; Verbindlichkeiten zum Skonto-Termin; ohne Zahlungsverhalten"');
    } finally {
      await sql`update company set liquiditaet_zahlungsverhalten = true`;
    }
  });

  it("nennt der neueste Auszug keinen Kontostand, steht der letzte Stand der Bank in den Hinweisen (#4343)", async () => {
    const giro = await konto("Giro", 1_000_000);
    const importId = await auszug(giro.id, "2026-11-16", "2026-11-30", null, null);
    await umsatz({ id: giro.id, importId }, "2026-11-20", -70_000);
    const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w" }, "csv", "2026-12-10");
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.csv).toContain("Hinweis;Der Kontostand von Giro ist der Stand der Bank vom 15.11.2026 plus die Umsätze bis 30.11.2026.");
    expect(datei.csv).not.toContain("Der Kontostand von Giro ist vom");
  });

  it("Vorschau mit Szenario: der Satz steht im Kopf, die Szenario-Spalten in den Tabellen", async () => {
    await konto("Giro", 1_000_000);
    await miete();
    const datei = await exportModul.liquiditaetExportDatei(
      { horizont: "4w", ueberfaellige: true, skonto: false, szenario: { kunde: "alle", tage: 30 } },
      "csv",
      "2026-12-10",
    );
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.csv).toContain("Szenario;Alle Kunden, Zahlung 30 Tage später.");
    expect(datei.csv).toContain("Im Szenario (Euro)");
    expect(datei.csv).toContain("Ende ohne Szenario (EUR)");
  });

  it("Vorschau mit Szenario: neben dem gezeigten Ende steht das ohne Szenario", async () => {
    await konto("Giro", 1_000_000);
    await sql`insert into vat_frequencies (year, from_month, frequency) values (2026, 1, 'monatlich'), (2027, 1, 'monatlich') on conflict do nothing`;
    const contactId = await kunde(contacts);
    await rechnung(contactId);
    const heute = "2026-12-10";
    // 45 Tage schieben den Eingang über das Ende der 4 Wochen hinaus, sonst wäre die Spalte leer
    const basis = (await liquiditaet.liquiditaetsvorschau(heute, "4w", {})).vorschau;
    const mit = (await liquiditaet.liquiditaetsvorschau(heute, "4w", { szenario: { kunde: contactId, tage: 45 } })).szenario!.vorschau;
    expect(mit.ende).not.toBe(basis.ende);
    const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w", szenario: { kunde: contactId, tage: 45 } }, "csv", heute);
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    const zeilen = datei.csv.split("\r\n");
    // Die Gesamt-Zeile: das Ende der gezeigten Ansicht (mit Szenario), in der letzten Spalte das ohne
    const gesamt = zeilen.find((z) => z.startsWith("Gesamt;"))!.split(";");
    expect(gesamt[4]).toBe(csvDecimal(mit.ende));
    expect(gesamt.at(-1)).toBe(csvDecimal(basis.ende));
    // Je Woche dasselbe: Ende der Woche im Szenario, dahinter das ohne, auch wo beide gleich sind
    const wochen = zeilen.slice(
      zeilen.findIndex((z) => z.startsWith("Woche;")) + 1,
      zeilen.findIndex((z) => z.startsWith("Gesamt;")),
    );
    const ersteWoche = wochen[0]!.split(";");
    expect(ersteWoche[4]).toBe(csvDecimal(mit.zeitraeume[0]!.ende));
    expect(ersteWoche.at(-1)).toBe(csvDecimal(basis.zeitraeume[0]!.ende));
    expect(wochen.map((z) => z.split(";").at(-1))).toEqual(basis.zeitraeume.map((z) => csvDecimal(z.ende)));
    // Ein Kunde ohne Eingänge ändert nichts: beide Enden sind gleich, und die Spalte bleibt trotzdem gefüllt
    const gleich = await exportModul.liquiditaetExportDatei({ horizont: "4w", szenario: { kunde: crypto.randomUUID(), tage: 45 } }, "csv", heute);
    if (gleich.format !== "csv") throw new Error("CSV erwartet");
    const zeilenGleich = gleich.csv.split("\r\n").map((z) => z.split(";"));
    const verlaufGleich = zeilenGleich.slice(
      zeilenGleich.findIndex(([erste]) => erste === "Woche") + 1,
      zeilenGleich.findIndex(([erste]) => erste === "Gesamt") + 1,
    );
    const enden = [...basis.zeitraeume.map((z) => z.ende), basis.ende].map((cent) => csvDecimal(cent));
    expect(verlaufGleich.map((z) => z[4])).toEqual(enden);
    expect(verlaufGleich.map((z) => z.at(-1))).toEqual(enden);
  });

  it("Vorschau ohne Planposten: der Satz steht im Kopf", async () => {
    await konto("Giro", 1_000_000);
    const laptop = await liquiditaet.savePlanposten(ACTOR, {
      bestehend: null,
      text: "Laptop",
      richtung: "aus",
      betrag: 250_000,
      ersterTermin: "2026-12-15",
      rhythmus: null,
      ende: null,
      sicherheit: "fest",
    });
    const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w", ohnePlanposten: laptop }, "csv", "2026-12-10");
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.csv).toContain("Szenario;ohne Planposten „Laptop“");
  });

  it("Vorschau als PDF: quer auf A4", async () => {
    await konto("Giro", 1_000_000);
    await miete();
    const datei = await exportModul.liquiditaetExportDatei({ horizont: "4w", ueberfaellige: true, skonto: false }, "pdf", "2026-12-10");
    if (datei.format !== "pdf") throw new Error("PDF erwartet");
    expect(datei.filename).toBe("Liquiditätsvorschau-2026-12-10-bis-2027-01-06-Testfirma.pdf");
    expect(new TextDecoder("latin1").decode(datei.pdf.subarray(0, 5))).toBe("%PDF-");
    const text = new TextDecoder("latin1").decode(datei.pdf);
    expect(Math.round(Number(/\/MediaBox \[0 0 ([\d.]+) /.exec(text)?.[1]))).toBe(842);
  }, 60_000);

  it("Rückblick als CSV: Kopf mit Aufnahme, Konten und Raster, Gründe und Vergleich je Woche", async () => {
    const giro = await konto("Giro", 1_000_000);
    await miete();
    await liquiditaet.runDueMomentaufnahme("2026-11-16");
    // Ein neuer Auszug nach der Aufnahme, damit der tatsächliche Stand bekannt ist
    giro.importId = await auszug(giro.id, "2026-11-16", "2026-12-07", 1_000_000, 380_000);
    await umsatz(giro, "2026-11-18", 120_000, "Zahlungseingang");
    const datei = await exportModul.rueckblickExportDatei({ aufnahme: "2026-11-16", raster: "woche" }, "csv", "2026-12-10");
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.filename).toBe("Liquidität-Rückblick-2026-11-16-Testfirma.csv");
    expect(datei.csv).toContain("Aufnahme;16.11.2026");
    expect(datei.csv).toContain("Konten;Giro");
    expect(datei.csv).toContain("Vergleich je;Woche");
    expect(datei.csv).toContain("Woher die Abweichung bis ");
    expect(datei.csv).toContain("Vergleich je Woche");
  });

  it("Rückblick ohne Aufnahme: der leere Zustand der Seite steht in der Datei", async () => {
    await konto("Giro", 1_000_000);
    const datei = await exportModul.rueckblickExportDatei({ raster: "woche" }, "csv", "2026-12-10");
    if (datei.format !== "csv") throw new Error("CSV erwartet");
    expect(datei.filename).toBe("Liquidität-Rückblick-2026-12-10-Testfirma.csv");
    expect(datei.csv).toContain("Aufnahme;noch keine Aufnahme");
    expect(datei.csv).toContain("Noch nichts zu vergleichen");
  });

  describe("Routen für die Steuerberatung", () => {
    const routen = {
      liquiditaet: () => import("../../../routes/api/auswertungen/liquiditaet.$format.ts"),
      "liquiditaet-rueckblick": () => import("../../../routes/api/auswertungen/liquiditaet-rueckblick.$format.ts"),
    };
    const abrufen = async (pfad: keyof typeof routen, format: string, abfrage = "") => {
      const { Route } = await routen[pfad]();
      const { handlers } = Route.options.server as { handlers: { GET: (args: LeseAnfrage<"format">) => Promise<Response> } };
      return handlers.GET({ request: new Request(`http://localhost/api/auswertungen/${pfad}/${format}${abfrage ? `?${abfrage}` : ""}`), params: { format } });
    };

    it("Vorschau: CSV mit der Auswahl aus der Adresse, Szenario im Kopf", async () => {
      await konto("Giro", 1_000_000);
      await miete();
      const heute = today();
      const bis = horizontEnde(heute, "4w");
      const antwort = await abrufen("liquiditaet", "csv", "horizont=4w&ueberfaellige=false&szenario=alle&tage=14");
      expect(antwort.status).toBe(200);
      const name = companyFilename(`Liquiditätsvorschau-${zeitraumImDateinamen({ von: heute, bis })}`, "Testfirma", "csv");
      expect(decodeURIComponent(antwort.headers.get("Content-Disposition")!)).toBe(`attachment; filename*=UTF-8''${name}`);
      const text = await antwort.text();
      expect(text).toContain("Szenario;Alle Kunden, Zahlung 14 Tage später.");
      expect(text).toContain('Annahmen;"ohne überfällige Forderungen; Verbindlichkeiten zur Fälligkeit;');
      expect(text).toContain(`Horizont;4 Wochen (${datumDeutsch(heute)}–${datumDeutsch(bis)})`);
    }, 60_000);

    it("Vorschau: PDF quer als Download", async () => {
      await konto("Giro", 1_000_000);
      const antwort = await abrufen("liquiditaet", "pdf", "horizont=13w");
      expect(antwort.status).toBe(200);
      expect(decodeURIComponent(antwort.headers.get("Content-Disposition")!)).toContain("Liquiditätsvorschau-");
      expect(await seitenbreite(antwort)).toBe(842);
    }, 60_000);

    it("Rückblick: CSV mit Aufnahme und Raster aus der Adresse", async () => {
      const giro = await konto("Giro", 1_000_000);
      await liquiditaet.runDueMomentaufnahme("2026-11-16");
      giro.importId = await auszug(giro.id, "2026-11-16", "2026-12-07", 1_000_000, 380_000);
      await umsatz(giro, "2026-11-18", 120_000);
      const antwort = await abrufen("liquiditaet-rueckblick", "csv", "aufnahme=2026-11-16&raster=monat");
      expect(antwort.status).toBe(200);
      const text = await antwort.text();
      expect(text).toContain("Aufnahme;16.11.2026");
      expect(text).toContain("Vergleich je;Monat");
      expect(text).toContain("Vergleich je Monat");
    }, 60_000);

    it.each([
      ["liquiditaet", "xlsx", "", 404],
      ["liquiditaet", "csv", "horizont=99", 404],
      ["liquiditaet-rueckblick", "xlsx", "", 404],
      ["liquiditaet-rueckblick", "csv", "aufnahme=kein-datum", 404],
    ] as const)("%s/%s?%s ergibt %i", async (pfad, format, abfrage, status) => {
      expect((await abrufen(pfad, format, abfrage)).status).toBe(status);
    });
  });
});
