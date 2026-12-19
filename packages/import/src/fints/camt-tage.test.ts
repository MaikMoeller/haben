import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCamt053 } from "../camt.ts";
import { camtTageOhneZone } from "./camt-tage.ts";
import { fintsStatement } from "./map.ts";
import { fintsClient, fintsKonten, fintsSynchronisieren, fintsUmsaetze } from "./sitzung.ts";
import { camtBericht, type FintsTestbank, startFintsTestbank } from "./testbank.ts";

const PRODUKT = { id: "TESTPRODUKT0123456789ABCD", version: "0.9" };
const IBAN = "DE02120300000000202051";
const TAGE = ["2026-10-05", "2026-12-05"];
const SALDOTAG = "2026-12-31";

/** Schreibweisen eines Tags, die xs:date und xs:dateTime erlauben; die ersten beiden stehen im Beispiel der comdirect (camt-tage.ts) */
const SCHREIBWEISEN: [string, (tag: string) => string][] = [
  ["Dt mit Offset", (tag) => `<Dt>${tag}${tag < "2026-10-25" ? "+02:00" : "+01:00"}</Dt>`],
  ["DtTm um Mitternacht mit Offset", (tag) => `<DtTm>${tag}T00:00:00.000${tag < "2026-10-25" ? "+02:00" : "+01:00"}</DtTm>`],
  ["DtTm kurz vor Mitternacht ohne Offset", (tag) => `<DtTm>${tag}T23:30:00</DtTm>`],
  ["Dt mit negativem Offset", (tag) => `<Dt>${tag}-01:00</Dt>`],
  ["Dt in UTC", (tag) => `<Dt>${tag}Z</Dt>`],
  ["Dt ohne Offset", (tag) => `<Dt>${tag}</Dt>`],
];

/** Bericht der Bank mit je einer Buchung an TAGE, jeder Tag (Buchung, Wertstellung, Saldo) in dieser Schreibweise */
function bericht(schreibweise: (tag: string) => string): string {
  const buchungen = TAGE.map((tag) => ({ tag, betrag: "1,00", name: "Muster GmbH", zweck: "Test", ref: tag }));
  return camtBericht(IBAN, { saldo: true, buchungen, tag: SALDOTAG }).replace(/<Dt>(\d{4}-\d{2}-\d{2})<\/Dt>/g, (_, tag: string) => schreibweise(tag));
}

describe.each([
  ["UTC", 0],
  ["Europe/Berlin", -120],
  ["America/New_York", 240],
])("Tage aus CAMT auf einem Server mit TZ=%s", (zone, minutenBisUtc) => {
  let bank: FintsTestbank;

  beforeAll(async () => {
    bank = await startFintsTestbank({ produktId: PRODUKT.id, konten: [{ iban: IBAN, nummer: "0000202051", name: "Girokonto" }] });
    bank.zustand.camt = true;
  });

  afterAll(() => bank.schliessen());

  beforeEach(() => {
    vi.stubEnv("TZ", zone);
    // Wirkte TZ nicht zur Laufzeit, liefe jeder Fall in der Zone des Rechners
    expect(new Date(2026, 9, 5).getTimezoneOffset()).toBe(minutenBisUtc);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function abrufen(xml: string) {
    bank.zustand.camtXml[IBAN] = [xml];
    const client = fintsClient(PRODUKT, { url: bank.url, blz: "12030000", benutzer: "max", pin: "12345" });
    await fintsSynchronisieren(client);
    client.selectTanMethod(921);
    await fintsSynchronisieren(client);
    const antwort = await fintsUmsaetze(client, fintsKonten(client).abrufbar[0]!, "2026-10-01", SALDOTAG);
    if (antwort.art !== "ok") throw new Error("Umsätze erwartet");
    return fintsStatement({ iban: IBAN, statements: antwort.wert, dateFrom: "2026-10-01", dateTo: SALDOTAG });
  }

  it.each(SCHREIBWEISEN)("übernimmt den Tag der Bank: %s", async (_, schreibweise) => {
    const auszug = await abrufen(bericht(schreibweise));
    expect(auszug.transactions.map((t) => [t.bookingDate, t.valueDate])).toEqual(TAGE.map((tag) => [tag, tag]));
    expect(auszug.statedBalance).toEqual({ date: SALDOTAG, amount: 200 });
    expect(auszug.warnings).toEqual([]);
  });

  it.each(SCHREIBWEISEN)("liest aus einer Datei denselben Tag: %s", (_, schreibweise) => {
    const datei = bericht(schreibweise).replaceAll("BkToCstmrAcctRpt", "BkToCstmrStmt").replaceAll("Rpt>", "Stmt>");
    expect(parseCamt053(datei).transactions.map((t) => [t.bookingDate, t.valueDate])).toEqual(TAGE.map((tag) => [tag, tag]));
  });
});

describe("camtTageOhneZone", () => {
  it("behält das Namensraum-Präfix", () => {
    expect(camtTageOhneZone("<n:BookgDt><n:DtTm>2026-10-05T00:00:00+02:00</n:DtTm></n:BookgDt>")).toBe("<n:BookgDt><n:Dt>2026-10-05</n:Dt></n:BookgDt>");
    expect(camtTageOhneZone("<ns-2:Dt>2026-10-05+02:00</ns-2:Dt>")).toBe("<ns-2:Dt>2026-10-05</ns-2:Dt>");
  });

  it("liest den Tag auch mit Leerraum darum", () => {
    expect(camtTageOhneZone("<Dt>\n  2026-10-05+02:00\n</Dt><DtTm> 2026-10-05T00:00:00+02:00 </DtTm>")).toBe("<Dt>2026-10-05</Dt><Dt>2026-10-05</Dt>");
  });

  it("lässt Zeitpunkte der Nachricht, andere Texte und kaputte Tage stehen", () => {
    const xml = "<CreDtTm>2026-10-05T00:00:00+02:00</CreDtTm><Ustrd>2026-10-05+02:00</Ustrd><Dt>2026-10-05+2</Dt><Dt>05.10.2026</Dt><Dt></Dt>";
    expect(camtTageOhneZone(xml)).toBe(xml);
  });
});
