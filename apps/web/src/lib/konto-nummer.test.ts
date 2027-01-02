import {
  ACCOUNTS,
  bareinnahmePosting,
  DARLEHEN_TEIL_KEYS,
  darlehenPosting,
  documentPosting,
  invoicePosting,
  type Kontenrahmen,
  steuerartenFor,
  steuerKontierung,
  steuerzahlungPosting,
  TAX_TREATMENT_KEYS,
  totalsFromTaxes,
} from "@haben/core";
import { describe, expect, it } from "vitest";
import {
  buchungsartKonten,
  bareinnahmeKonto,
  behandlungKonto,
  behandlungText,
  darlehenTeile,
  eingangSteuerKonten,
  mitNummer,
  steuerzahlungKonto,
} from "./konto-nummer.ts";

const KONTENRAHMEN: Kontenrahmen[] = ["SKR03", "SKR04"];
const KALENDERJAHR = { beginnMonat: 1, gruendung: null };

describe("Kontonummern in Auswahllisten (#4566)", () => {
  it.each(KONTENRAHMEN)("%s: nennt je Steuerbehandlung das Konto, auf das die Rechnung bucht, bei Ist und Soll", (kontenrahmen) => {
    for (const treatment of TAX_TREATMENT_KEYS.filter((t) => t !== "regulaer")) {
      for (const assetDisposal of [false, true]) {
        for (const versteuerung of ["ist", "soll"] as const) {
          const zeilen = invoicePosting(totalsFromTaxes([{ rate: 0, base: 5_000, tax: 0 }]), kontenrahmen, versteuerung, treatment, assetDisposal);
          expect(zeilen.map((z) => z.account)).toContain(behandlungKonto(kontenrahmen, treatment, assetDisposal));
        }
      }
    }
  });

  it("nennt das Konto hinter dem Namen, „Regulär“ ohne: Dort legt es erst der Steuersatz fest", () => {
    expect(behandlungText("SKR04", "drittland")).toBe("Nicht-EU-Ausland: Dienstleistung, ohne deutsche Umsatzsteuer (4338)");
    expect(behandlungText("SKR03", "drittland")).toBe("Nicht-EU-Ausland: Dienstleistung, ohne deutsche Umsatzsteuer (8338)");
    expect(behandlungText("SKR04", "regulaer")).toBe("Inland: Regulär (19 %, 7 % oder 0 %)");
  });

  it("lässt den Namen ohne Kontenrahmen oder Konto, wie er ist", () => {
    expect(behandlungText(null, "drittland")).toBe("Nicht-EU-Ausland: Dienstleistung, ohne deutsche Umsatzsteuer");
    expect(mitNummer("Anlagegut", null)).toBe("Anlagegut");
  });

  it("nennt am Beleg nach § 13b Steuer und Vorsteuer, für Kleinunternehmer ohne Vorsteuer; wo der Satz entscheidet, nichts", () => {
    expect(eingangSteuerKonten("SKR04", "eu", false)).toBe("Umsatzsteuer 3837, Vorsteuer 1407");
    expect(eingangSteuerKonten("SKR03", "drittland", false)).toBe(`Umsatzsteuer ${ACCOUNTS.SKR03.ustRc}, Vorsteuer ${ACCOUNTS.SKR03.vorsteuerRc}`);
    expect(eingangSteuerKonten("SKR04", "bau", true)).toBe("Umsatzsteuer 3837");
    expect(eingangSteuerKonten("SKR04", null, false)).toBeNull();
    expect(eingangSteuerKonten("SKR04", "ig_erwerb", false)).toBeNull();
  });

  it.each(KONTENRAHMEN)("%s: nennt am Beleg nach § 13b die Konten, auf die er bucht", (kontenrahmen) => {
    const summen = totalsFromTaxes([{ rate: 1900, base: 10_000, tax: 1_900 }]);
    for (const art of ["eu", "drittland", "bau"] as const) {
      for (const kleinunternehmer of [false, true]) {
        const gebucht = documentPosting(summen, "edv", kontenrahmen, "einzelunternehmen", "bank", !kleinunternehmer, undefined, 0, art).map((z) => z.account);
        const { ustRc, vorsteuerRc } = ACCOUNTS[kontenrahmen];
        const genannt = eingangSteuerKonten(kontenrahmen, art, kleinunternehmer)!.match(/[0-9]{4}/g);
        expect(genannt).toEqual([ustRc, vorsteuerRc].filter((konto) => gebucht.includes(konto)));
      }
    }
  });

  it.each(KONTENRAHMEN)("%s: nennt bei jeder Steuerzahlung nur ein Konto, auf das sie ganz bucht", (kontenrahmen) => {
    const bookingDate = "2026-06-10";
    let genannt = 0;
    for (const rechtsform of ["einzelunternehmen", "gbr", "gmbh"] as const) {
      for (const art of steuerartenFor(rechtsform)) {
        for (const posten of ["steuer", "zinsen233a"] as const) {
          for (const [jahr, amount] of [
            [2026, -100],
            [2025, -100],
            [2025, 100],
          ] as const) {
            const angabe = { art, jahr, posten };
            const konto = steuerzahlungKonto(kontenrahmen, rechtsform, KALENDERJAHR, angabe, { amount, bookingDate });
            if (!konto) continue;
            genannt++;
            const kontierung = steuerKontierung(angabe, amount, bookingDate, kontenrahmen, rechtsform, false, KALENDERJAHR);
            if (!kontierung.ok) throw new Error(`${art} ${posten} ${jahr}: Nummer ohne Buchung`);
            const gebucht = steuerzahlungPosting(kontierung, amount, 0, kontenrahmen).map((z) => z.account);
            expect(gebucht.filter((k) => k !== ACCOUNTS[kontenrahmen].bank)).toEqual([konto]);
          }
        }
      }
    }
    expect(genannt).toBeGreaterThan(10);
  });

  it("nennt bei „Privat“ für einen Eingang die Einlage, für einen Ausgang die Entnahme, in der GmbH beide Male dasselbe Konto", () => {
    expect(buchungsartKonten("privat", "SKR04", "einzelunternehmen")).toEqual({ eingang: "2180", ausgang: "2100" });
    expect(buchungsartKonten("privat", "SKR03", "einzelunternehmen")).toEqual({ eingang: "1890", ausgang: "1800" });
    const { eingang, ausgang } = buchungsartKonten("privat", "SKR04", "gmbh");
    expect(eingang).toBe(ausgang);
  });

  it.each(KONTENRAHMEN)("%s: nennt das Konto, auf das eine Bareinnahme bucht", (kontenrahmen) => {
    for (const angabe of [
      { behandlung: "regulaer", steuersatz: 1900 },
      { behandlung: "regulaer", steuersatz: 700 },
      { behandlung: "kleinunternehmer", steuersatz: 0 },
    ] as const) {
      expect(bareinnahmePosting(angabe, 5_000, kontenrahmen).map((z) => z.account)).toContain(bareinnahmeKonto(kontenrahmen, angabe));
    }
  });

  it("richtet das Konto einer Steuerzahlung nach Jahr und Richtung; was Haben nicht bucht, hat keine Nummer", () => {
    const konto = (jahr: number, betrag: number) =>
      steuerzahlungKonto("SKR04", "gmbh", KALENDERJAHR, { art: "kst", jahr, posten: "steuer" }, { amount: betrag, bookingDate: "2026-06-10" });
    expect(new Set([konto(2026, -100), konto(2025, 100)]).size).toBe(2);
    // Eine Nachzahlung für ein Vorjahr verbraucht zuerst die Rückstellung, erst dann bucht sie auf den Steueraufwand
    expect(konto(2025, -100)).toBeNull();
    const ust = { art: "ust", jahr: 2026, posten: "steuer" } as const;
    expect(steuerzahlungKonto("SKR04", "gmbh", KALENDERJAHR, ust, { amount: -100, bookingDate: "2026-06-10" })).toBeNull();
  });

  it("nennt auf einem privaten Konto keine Nummer für Steuern des Inhabers, weil Haben sie dort nicht bucht", () => {
    const est = { art: "est", jahr: 2025, posten: "steuer" } as const;
    const zahlung = { amount: -100, bookingDate: "2026-06-10" };
    expect(steuerzahlungKonto("SKR04", "einzelunternehmen", KALENDERJAHR, est, zahlung)).toBe("2150");
    expect(steuerzahlungKonto("SKR04", "einzelunternehmen", KALENDERJAHR, est, zahlung, true)).toBeNull();
  });

  it("nennt je Teil eines Darlehens das gebuchte Konto, Zinsen auf dem eigenen Zinskonto", () => {
    const darlehen = { geber: "bank", laufzeit: "bis5", zweck: "betrieb" } as const;
    const konten = darlehenTeile(darlehen, "SKR04");
    for (const teil of DARLEHEN_TEIL_KEYS) {
      expect(darlehenPosting(darlehen, teil, 100, "SKR04").map((z) => z.account)).toContain(konten[teil]);
    }
    const eigenes = darlehenTeile(darlehen, "SKR04", "7321");
    expect(eigenes).toEqual({ ...konten, zins: "7321" });
  });
});
