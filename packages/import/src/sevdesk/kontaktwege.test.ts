import { describe, expect, it } from "vitest";
import { mapSevContactDetails } from "./kontaktfelder.ts";
import { mapSevContactWays, sevWaysByContact } from "./kontaktwege.ts";
import type { SevCommunicationWay, SevContact } from "./types.ts";

const way = (type: string, value: string, key?: string, main: SevCommunicationWay["main"] = "0"): SevCommunicationWay => ({
  id: `${type}-${value}`,
  contact: { id: "7", objectName: "Contact" },
  type,
  value,
  main,
  ...(key ? { key: { id: key, objectName: "CommunicationWayKey" } } : {}),
});

// #916: Aufbau und Arten wie am echten Konto (Version 1.0, 22.12.2026), Werte erfunden
describe("Kontaktwege aus sevDesk", () => {
  it("übernimmt zwei E-Mails, Telefon, Mobilnummer und Webseite, den Hauptweg zuerst", () => {
    expect(
      mapSevContactWays([
        way("EMAIL", "rechnung@example.com", "8"),
        way("EMAIL", " info@example.com ", "2", "1"),
        way("PHONE", "+49 30 1234", "2"),
        way("MOBILE", "0151 5678", "2"),
        way("WEB", "www.example.com", "2"),
      ]),
    ).toEqual([
      { art: "email", zweck: "allgemein", wert: "info@example.com" },
      { art: "email", zweck: "buchhaltung", wert: "rechnung@example.com" },
      { art: "telefon", zweck: "arbeit", wert: "+49 30 1234" },
      { art: "telefon", zweck: "mobil", wert: "0151 5678" },
      { art: "webseite", zweck: "allgemein", wert: "www.example.com" },
    ]);
  });

  it.each([
    ["1", "privat", "allgemein"],
    ["2", "arbeit", "allgemein"],
    ["3", "fax", "allgemein"],
    ["4", "mobil", "allgemein"],
    ["5", "arbeit", "allgemein"],
    ["6", "arbeit", "allgemein"],
    ["7", "arbeit", "allgemein"],
    ["8", "arbeit", "buchhaltung"],
    [undefined, "arbeit", "allgemein"],
  ])("ordnet die Art %s dem Zweck %s (Telefon) bzw. %s (E-Mail) zu", (key, phone, mail) => {
    const [, email, telefon] = mapSevContactWays([way("EMAIL", "a@example.com", "2", true), way("EMAIL", "b@example.com", key), way("PHONE", "030 1", key)]);
    expect([telefon!.zweck, email!.zweck]).toEqual([phone, mail]);
  });

  it("stellt eine Faxnummer hinter die Telefonnummern, auch als Hauptweg, und nimmt jeden Wert je Art einmal; Leeres fällt weg", () => {
    const ways = [way("PHONE", "030 99", "3", "1"), way("PHONE", "030  1", "2"), way("MOBILE", "030 1", "4"), way("EMAIL", "a@example.com"), way("WEB", " ")];
    expect(mapSevContactWays(ways).map((e) => `${e.zweck} ${e.wert}`)).toEqual(["arbeit 030 1", "allgemein a@example.com", "fax 030 99"]);
  });

  it("behält den Zweck Buchhaltung, wenn dieselbe Adresse auch als Hauptadresse vorkommt", () => {
    const ways = [way("EMAIL", "A@example.com", "2", "1"), way("EMAIL", "a@example.com", "8"), way("EMAIL", "news@example.com", "7")];
    expect(mapSevContactWays(ways).map((e) => `${e.zweck} ${e.wert}`)).toEqual(["buchhaltung A@example.com", "allgemein news@example.com"]);
  });

  it("teilt ein E-Mail-Feld mit mehreren Adressen", () => {
    expect(mapSevContactWays([way("EMAIL", "a@example.com; b@example.com,", "2")]).map((e) => e.wert)).toEqual(["a@example.com", "b@example.com"]);
  });

  it("gruppiert nach Kontakt und übergeht Einträge ohne", () => {
    const grouped = sevWaysByContact([
      way("EMAIL", "a@example.com"),
      { ...way("WEB", "example.com"), contact: { id: 7 } },
      { ...way("WEB", "x"), contact: null },
    ]);
    expect([...grouped].map(([id, list]) => [id, list.length])).toEqual([["7", 2]]);
  });
});

// #3773: IBAN und Skonto mit den Grenzen des Kontaktformulars
describe("Skonto, IBAN und Zahlungsziel aus sevDesk", () => {
  const read = (fields: Record<string, unknown>) => mapSevContactDetails({ id: "1", ...fields } as SevContact);
  const skonto = (percent: unknown, days: unknown) => read({ defaultCashbackPercent: percent, defaultCashbackTime: days });

  it("liest den Satz in Basispunkten ohne Rundungsfehler", () => {
    expect(skonto("2.5", "10").skonto).toEqual({ days: 10, percent: 250 });
    expect(skonto("2,55", 14).skonto).toEqual({ days: 14, percent: 255 });
    expect(skonto(1.15, "7").skonto).toEqual({ days: 7, percent: 115 });
  });

  it("nennt, was das Kontaktformular nicht annimmt, mit Grund; ohne Satz gibt es kein Skonto", () => {
    expect(skonto("2", null)).toMatchObject({ skonto: null, problems: { skonto: "Skonto 2 %: sevDesk nennt keine Frist, nur im Archiv" } });
    expect(skonto("2", "121").problems.skonto).toBe("Skonto 2 % in 121 Tagen: Skontofrist höchstens 120 Tage, nur im Archiv");
    expect(skonto("2.555", "10").problems.skonto).toBe("Skonto 2,555 % in 10 Tagen: kein Satz mit höchstens zwei Nachkommastellen, nur im Archiv");
    for (const satz of ["abc", "2e1", "-2"])
      expect(skonto(satz, "10")).toMatchObject({ skonto: null, problems: { skonto: expect.stringContaining("kein Satz") } });
    for (const frist of ["10.00", "10,0"]) expect(skonto("2", frist).skonto).toEqual({ days: 10, percent: 200 });
    expect(skonto("2", "10.5").problems.skonto).toContain("keine Frist in ganzen Tagen");
    expect(skonto("100", "10").problems.skonto).toContain("Skonto unter 100 %");
    for (const leer of [skonto(null, null), skonto("0", "0"), skonto(null, "10")]) expect(leer).toMatchObject({ skonto: null, problems: {} });
  });

  it("übernimmt nur eine IBAN mit richtiger Prüfziffer, ohne Leerzeichen", () => {
    expect(read({ bankAccount: "de02 1203 0000 0000 2020 51" })).toMatchObject({ iban: "DE02120300000000202051", problems: {} });
    expect(read({ bankAccount: "DE03 1203 0000 0000 2020 51" })).toMatchObject({
      iban: "",
      problems: { iban: "IBAN „DE03 1203 0000 0000 2020 51“ stimmt nicht (Prüfziffer oder Länge), nur im Archiv" },
    });
    expect(read({ bankAccount: "" })).toMatchObject({ iban: "", problems: {} });
  });

  it("liest das Zahlungsziel in ganzen Tagen von 0 bis 120, leer bleibt leer (#2585)", () => {
    const ziel = (tage: unknown) => read({ defaultTimeToPay: tage });
    for (const [tage, erwartet] of [
      ["0", 0],
      [0, 0],
      ["30", 30],
      ["14.00", 14],
      ["120", 120],
    ] as const)
      expect(ziel(tage)).toMatchObject({ zahlungsziel: erwartet, problems: {} });
    for (const leer of [null, undefined, ""]) expect(ziel(leer)).toMatchObject({ zahlungsziel: null, problems: {} });
    for (const tage of ["121", "-5", "14.5", "bald"]) expect(ziel(tage)).toMatchObject({ zahlungsziel: null, problems: { zahlungsziel: expect.any(String) } });
    expect(ziel("14.5").problems.zahlungsziel).toBe("Zahlungsziel 14,5 Tage: Haben nimmt ganze Tage von 0 bis 120, nur im Archiv");
  });
});
