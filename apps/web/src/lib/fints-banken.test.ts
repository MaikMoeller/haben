import { describe, expect, it } from "vitest";
import { FINTS_BANKEN, sucheFintsBank } from "./fints-banken.ts";

describe("Bank für FinTS suchen", () => {
  it.each(["tArGo", "30020900", "300 209 00", "de85 3002 0900 0000 0000 00"])("findet über %s den vollständigen Zugang", (eingabe) => {
    expect(sucheFintsBank(eingabe).hits).toEqual([
      { name: "TARGOBANK", blz: "30020900", url: "https://fints.targobank.de/travicretail_fints30pintanbroker/FinTs30PinTanHttpGate" },
    ]);
  });

  it("findet Namen in anderer Wortfolge und unterscheidet die Zugänge der Frankfurter Sparkasse", () => {
    expect(sucheFintsBank("sparkasse frankfurt").hits).toEqual([
      { name: "Frankfurter Sparkasse", blz: "50050201", url: "https://banking-hs6.s-fints-pt-hs.de/fints30" },
    ]);
    expect(sucheFintsBank("1822direkt").hits[0]?.url).toBe("https://fints.1822direkt.com/fints/hbci");
  });

  it.each(["500502", "5005020", "50050201"])("lässt beim Tippen der gemeinsamen BLZ %s den direkten Zugang vorn", (eingabe) => {
    expect(sucheFintsBank(eingabe).hits.map((bank) => bank.blz)).toEqual(["50050201", "50050222"]);
  });

  it.each(["DE24 5005 0201 0000 0000 00", "500 502 01"])("bietet zu %s beide Zugänge mit der jeweiligen FinTS-BLZ an", (eingabe) => {
    const { hits } = sucheFintsBank(eingabe);
    expect(hits.map((bank) => [bank.name, bank.blz])).toEqual([
      ["Frankfurter Sparkasse", "50050201"],
      ["1822direkt", "50050222"],
    ]);
  });

  it("findet die DKB mit ausgeschriebenem Namen und FYRST über die Postbank", () => {
    expect(sucheFintsBank("deutsche kreditbank").hits[0]?.blz).toBe("12030000");
    expect(sucheFintsBank("fyrst").hits[0]?.blz).toBe("10010010");
  });

  it.each(["Beispielbank", "99999999", "DE23 9999 9999 0000 0000 00", "DE85 3002 0900", "DE00 3002 0900 0000 0000 00", "AT85 3002 0900 0000 0000 00"])(
    "übernimmt bei %s keinen Treffer aus einem Teil der Eingabe",
    (eingabe) => expect(sucheFintsBank(eingabe).hits).toEqual([]),
  );

  it("hat je Zugang eine achtstellige BLZ und eine HTTPS-Adresse ohne Zugangsdaten, Suchparameter oder Sprungmarke", () => {
    expect(new Set(FINTS_BANKEN.map((bank) => bank.blz)).size).toBe(FINTS_BANKEN.length);
    for (const { blz, url } of FINTS_BANKEN) {
      expect(blz).toMatch(/^\d{8}$/);
      const ziel = new URL(url);
      expect(url).toBe(`https://${ziel.hostname}${ziel.pathname}`);
      const weitere = FINTS_BANKEN.filter((bank) => bank.kontoBlz === blz);
      expect(sucheFintsBank(blz).hits.map((bank) => bank.url)).toEqual([url, ...weitere.map((bank) => bank.url)]);
    }
  });
});
