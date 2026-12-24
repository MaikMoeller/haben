import { batteryOffered } from "@haben/core";
import { describe, expect, it } from "vitest";
import type { AssetFormValues } from "./AssetForm.tsx";
import { assetState, type AssetState, rateHint, readAsset } from "./asset-form-lesen.ts";

const pkw: AssetFormValues = {
  name: "VW Passat",
  kind: "kfz",
  method: "linear",
  acquisitionDate: "2026-03-15",
  cost: 3_000_000,
  usefulLifeMonths: 72,
  degressiveRate: null,
  linearFromYear: null,
  memoValue: false,
  openingDate: "",
  openingBookValue: 0,
  kost1Id: "1ba4a840-cc02-49a4-90be-c13c2fb4c389",
  kost2Id: "bc371ca7-5725-49c5-b261-55ee9ed02903",
  disposalDate: null,
  disposalWithdrawal: null,
  privateUse: null,
  note: "",
};

describe("readAsset", () => {
  it("gibt die gespeicherten Werte unverändert zurück", () => {
    const { values, errors } = readAsset(assetState(pkw), false);
    expect(Object.values(errors).every((e) => e === null)).toBe(true);
    expect(values).toEqual(pkw);
  });

  it("nennt fehlende Angaben je Feld und gibt dann keine Werte", () => {
    const { values, errors } = readAsset({ ...assetState(pkw), name: " ", years: "", cost: "abc" }, true);
    expect(values).toBeNull();
    expect(errors.name).toBe("Trag eine Bezeichnung ein.");
    expect(errors.years).toContain("Nutzungsdauer");
    expect(errors.cost).not.toBeNull();
    expect(errors.openingDate).toBe("Wähle den ersten Tag in Haben.");
  });

  it("meldet ein Datum nach 2100 am Feld, ein gesperrtes hält das Speichern nicht auf (#3804)", () => {
    const bis = "Wähle einen Tag bis zum 31.12.2100.";
    const vertippt = { ...assetState(pkw), acquisitionDate: "9999-05-01", openingDate: "9999-05-01", openingBookValue: "900,00", disposalDate: "9999-06-01" };
    const neu = readAsset(vertippt, true);
    expect(neu.values).toBeNull();
    expect(neu.errors).toMatchObject({ acquisitionDate: bis, openingDate: bis, disposalDate: bis });
    expect(readAsset({ ...vertippt, disposalDate: "" }, false).values).toBeNull();
    expect(readAsset({ ...assetState(pkw), disposalDate: "9999-06-01" }, false).values).toBeNull();
    const gesperrt = readAsset({ ...vertippt, disposalDate: "" }, true, true);
    expect(gesperrt.errors).toMatchObject({ acquisitionDate: null, openingDate: null, disposalDate: null });
    expect(gesperrt.values).not.toBeNull();
  });

  it("verlangt bei der Übernahme Anschaffungsdatum und Restbuchwert, 0 € ist einer", () => {
    const uebernahme = { ...assetState(pkw), openingDate: "2026-04-01", openingBookValue: "0,00" };
    expect(readAsset(uebernahme, true).values).toMatchObject({ openingBookValue: 0 });
    expect(readAsset({ ...uebernahme, openingBookValue: "" }, true).values).toBeNull();
    expect(readAsset({ ...uebernahme, acquisitionDate: "" }, true).values).toBeNull();
  });

  it("verlangt als ersten Tag in Haben einen Monatsersten oder den Anschaffungstag (#2714)", () => {
    const uebernahme = { ...assetState({ ...pkw, acquisitionDate: "2025-10-01" }), openingDate: "2025-12-31", openingBookValue: "1.140,00" };
    const falsch = readAsset(uebernahme, true);
    expect(falsch.values).toBeNull();
    expect(falsch.errors.openingDate).toBe(
      "Der 31.12.2025 ist der letzte Tag des Jahres: Nimm den 01.01.2026 als ersten Tag in Haben; der Restbuchwert gilt zum Vortag.",
    );
    // Der Anschaffungstag gilt beim Wechsel unter dem Jahr; ein gesperrter Tag hält das Speichern nicht auf
    expect(readAsset({ ...uebernahme, openingDate: "2025-10-01" }, true).values).not.toBeNull();
    expect(readAsset(uebernahme, true, true).values).not.toBeNull();
  });

  it("nimmt bei der Privatnutzung den Vorschlag, bis der Satz von Hand gewählt ist", () => {
    const privat = { ...assetState(pkw), privateUsed: true, listPrice: "40.000,00", drive: "verbrenner" as const };
    const vorschlag = readAsset(privat, false);
    expect(vorschlag.effectiveRate).toBe(vorschlag.suggestion);
    expect(vorschlag.values?.privateUse).toMatchObject({ rate: vorschlag.suggestion });
    const vonHand = readAsset({ ...privat, rate: 50, rateTouched: true }, false);
    expect(vonHand.values?.privateUse).toMatchObject({ rate: 50 });
    expect(vonHand.monthly).not.toBeNull();
  });

  it("schlägt beim Elektroauto bis 60.000 € für 2019 allein 0,5 % vor und behält die Wahl von Hand (#3145)", () => {
    const auto = {
      ...assetState({ ...pkw, acquisitionDate: "2019-01-01", disposalDate: "2019-12-31" }),
      privateUsed: true,
      drive: "elektro" as const,
      listPrice: "60.000,00",
    };
    const bis2019 = readAsset(auto, false);
    expect(bis2019.suggestion).toBe(50);
    expect(bis2019.values?.privateUse).toMatchObject({ rate: 50 });
    expect(bis2019.monthly?.withdrawal).toBe(30_000);
    expect(readAsset({ ...auto, rate: 25, rateTouched: true }, false).effectiveRate).toBe(25);
    expect(readAsset({ ...auto, openingDate: "2020-01-01", disposalDate: "" }, true).suggestion).toBe(25);
  });

  it("verlangt bei Privatnutzung einen Listenpreis", () => {
    const { values, errors } = readAsset({ ...assetState(pkw), privateUsed: true, listPrice: "" }, false);
    expect(values).toBeNull();
    expect(errors.listPrice).not.toBeNull();
  });

  describe("Batterieabschlag (#3132)", () => {
    const zoe = { ...assetState({ ...pkw, acquisitionDate: "2018-03-15" }), privateUsed: true, listPrice: "45.000,00", drive: "elektro" as const };

    it("mindert die Entnahme um 25,4 kWh × 250 € (BMF-Beispiel 1), Erstzulassung vorbelegt mit dem Jahr der Anschaffung", () => {
      const gelesen = readAsset({ ...zoe, batteryCapacity: "25,4" }, false);
      expect(gelesen.batteryOffered).toBe(true);
      expect(gelesen.batteryDeduction).toBe(635_000);
      expect(gelesen.monthly).toMatchObject({ withdrawal: 38_600, vatBase: 36_000 });
      expect(gelesen.values?.privateUse).toEqual({
        listPrice: 4_500_000,
        drive: "elektro",
        rate: 100,
        vat: true,
        battery: { capacity: 25_400, firstRegistrationYear: 2018 },
      });
      const gebraucht = readAsset({ ...zoe, batteryCapacity: "25,4", firstRegistration: "2015", firstRegistrationTouched: true }, false);
      expect(gebraucht.values?.privateUse).toHaveProperty("battery", { capacity: 25_400, firstRegistrationYear: 2015 });
    });

    it("ohne Kapazität kein Abschlag; bei 0,5 %, ab 2023, beim Elektroauto ab 2019 oder beim Verbrenner geht eine getippte Kapazität nicht mit", () => {
      expect(readAsset(zoe, false).values?.privateUse).not.toHaveProperty("battery");
      for (const anders of [
        { ...zoe, rate: 50 as const, rateTouched: true },
        { ...zoe, acquisitionDate: "2023-02-01" },
        { ...zoe, acquisitionDate: "2020-06-01", rate: 100 as const, rateTouched: true },
        { ...zoe, drive: "verbrenner" as const },
      ]) {
        const gelesen = readAsset({ ...anders, batteryCapacity: "25,4" }, false);
        expect(gelesen.batteryOffered).toBe(false);
        expect(gelesen.values?.privateUse).not.toHaveProperty("battery");
      }
    });

    it("nimmt für die Batterie die Lieferung und behält für die Anlage den Buchungstag", () => {
      const auto = { ...zoe, acquisitionDate: "2019-01-02", privateUseDate: "2018-12-31", batteryCapacity: "25,4" };
      const gelesen = readAsset(auto, false);
      expect(gelesen.suggestion).toBe(100);
      expect(gelesen.firstRegistrationText).toBe("2018");
      expect(gelesen.values?.acquisitionDate).toBe("2019-01-02");
      expect(gelesen.values?.privateUse).toHaveProperty("battery", { capacity: 25_400, firstRegistrationYear: 2018 });
      expect(readAsset({ ...auto, firstRegistration: "2019", firstRegistrationTouched: true }, false).values).toBeNull();
    });

    it("prüft die Grenzen für Kapazität und Erstzulassung wie der Server", () => {
      const auto = { ...zoe, batteryCapacity: "1.000,001", firstRegistration: "1899", firstRegistrationTouched: true };
      const gelesen = readAsset(auto, false);
      expect(gelesen.errors.batteryCapacity).toBeTruthy();
      expect(gelesen.errors.firstRegistration).toBeTruthy();
      expect(gelesen.values).toBeNull();
      expect(readAsset({ ...auto, batteryCapacity: "1.000", firstRegistration: "1900" }, false).values).not.toBeNull();
    });

    it("beim Wechsel zum Fahrrad zählen weder die Kapazität des Autos noch Fehler daran (#530)", () => {
      for (const batteryCapacity of ["25,4", "viel"]) {
        const rad = readAsset({ ...zoe, kind: "transport", listPrice: "4.080,00", batteryCapacity }, false);
        expect(rad.batteryOffered).toBe(false);
        expect(rad.batteryDeduction).toBeNull();
        expect(rad.errors.batteryCapacity).toBeNull();
        expect(rad.values?.privateUse).toEqual({ vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: true });
        expect(rad.monthly).toEqual({ withdrawal: 0, vatBase: 3_200, vat: 608 });
      }
    });

    it("nennt eine unlesbare Kapazität und eine Erstzulassung nach der Anschaffung am Feld", () => {
      const kapazitaet = readAsset({ ...zoe, batteryCapacity: "viel" }, false);
      expect(kapazitaet.values).toBeNull();
      expect(kapazitaet.errors.batteryCapacity).toBe("Trag die Batteriekapazität in kWh ein, etwa 25,4, oder lass das Feld leer.");
      const jahr = readAsset({ ...zoe, batteryCapacity: "25,4", firstRegistration: "2019", firstRegistrationTouched: true }, false);
      expect(jahr.values).toBeNull();
      expect(jahr.errors.firstRegistration).toBe("Trag ein Jahr bis 2018 ein; die Erstzulassung liegt nicht nach der Anschaffung.");
      expect(readAsset({ ...zoe, batteryCapacity: "25,4", firstRegistration: "18", firstRegistrationTouched: true }, false).errors.firstRegistration).toBe(
        "Trag das Jahr vierstellig ein, etwa 2016.",
      );
    });

    it("liest eine gespeicherte Kapazität samt Erstzulassung unverändert zurück", () => {
      const gespeichert: AssetFormValues = {
        ...pkw,
        acquisitionDate: "2018-03-15",
        privateUse: { listPrice: 4_500_000, drive: "hybrid", rate: 100, vat: true, battery: { capacity: 9_800, firstRegistrationYear: 2016 } },
      };
      const state = assetState(gespeichert);
      expect(state).toMatchObject({ batteryCapacity: "9,8", firstRegistration: "2016", firstRegistrationTouched: true });
      expect(readAsset(state, false).values).toEqual(gespeichert);
    });

    it("beim gespeicherten Neuwagen folgt das Jahr weiter der Anschaffung, wenn sie berichtigt wird", () => {
      const neu: AssetFormValues = {
        ...pkw,
        acquisitionDate: "2018-03-15",
        privateUse: { listPrice: 4_500_000, drive: "hybrid", rate: 100, vat: true, battery: { capacity: 9_800, firstRegistrationYear: 2018 } },
      };
      const state = assetState(neu);
      expect(state.firstRegistrationTouched).toBe(false);
      const berichtigt = readAsset({ ...state, acquisitionDate: "2019-02-01" }, false);
      expect(berichtigt.firstRegistrationText).toBe("2019");
      expect(berichtigt.values?.privateUse).toHaveProperty("battery", { capacity: 9_800, firstRegistrationYear: 2019 });
    });
  });

  it("Fahrrad unter „Sonstige Transportmittel“ (#530): Preisempfehlung, Umsatzsteuer und Abschlag, keine Entnahme", () => {
    const rad: AssetFormValues = {
      ...pkw,
      name: "E-Bike",
      kind: "transport",
      usefulLifeMonths: 84,
      privateUse: { vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: false },
    };
    const gespeichert = readAsset(assetState(rad), false);
    expect(gespeichert.values).toEqual(rad);
    expect(gespeichert.monthly).toEqual({ withdrawal: 0, vatBase: 4_000, vat: 760 });
    // Neu angehakt: mit Abschlag, wie die Vereinfachung es vorsieht
    const neu = readAsset({ ...assetState({ ...rad, privateUse: null }), privateUsed: true, listPrice: "4.080,00" }, false);
    expect(neu.values?.privateUse).toEqual({ vehicle: "fahrrad", listPrice: 408_000, vat: true, withCostDeduction: true });
    expect(readAsset({ ...assetState(rad), listPrice: "" }, false).errors.listPrice).toContain("Preisempfehlung");
    // Andere Arten haben keine Privatnutzung; ein Häkchen aus einer vorigen Wahl geht nicht mit
    expect(readAsset({ ...assetState(rad), kind: "sonstiges" }, false).values?.privateUse).toBeNull();
  });

  it("Entnahme (#1970): Entnahmewert und Vorsteuer beim Kauf gehen nur mit Abgangsdatum mit", () => {
    const entnahme = { ...assetState(pkw), disposalDate: "2027-03-20", disposalKind: "entnahme" as const, withdrawalValue: "800,00", withdrawalInputVat: true };
    expect(readAsset(entnahme, false).values?.disposalWithdrawal).toEqual({ value: 80_000, inputVat: true });
    expect(readAsset({ ...entnahme, disposalKind: "abgang" }, false).values?.disposalWithdrawal).toBeNull();
    expect(readAsset({ ...entnahme, disposalDate: "" }, false).values?.disposalWithdrawal).toBeNull();
    expect(readAsset(assetState({ ...pkw, disposalDate: "2027-03-20", disposalWithdrawal: { value: 0, inputVat: false } }), false).values).toMatchObject({
      disposalWithdrawal: { value: 0, inputVat: false },
    });
  });

  it("Entnahme ohne gültigen Entnahmewert ist ein Fehler am Feld", () => {
    const { values, errors } = readAsset({ ...assetState(pkw), disposalDate: "2027-03-20", disposalKind: "entnahme", withdrawalValue: "" }, false);
    expect(values).toBeNull();
    expect(errors.withdrawalValue).toContain("Entnahmewert");
  });
});

describe("Hinweis am Satz der Privatnutzung (#3145)", () => {
  // Zwischen Zahl und Prozentzeichen steht ein geschütztes Leerzeichen; hier zum Lesen ein normales
  const hint = (drive: AssetState["drive"], price: number | null, acquisitionDate: string, rate: AssetState["rate"], openingDate = "", disposalDate = "") =>
    rateHint(drive, price, { acquisitionDate, openingDate, disposalDate, privateUseDate: null }, rate)?.replaceAll("\u00a0%", " %");
  const bedingung = "0,5 % nur bei höchstens 50\u00a0g CO₂/km oder genug elektrischer Reichweite, sonst gilt 1 %.";

  it("empfiehlt ab 2031 keinen Bruchteil und keinen Batterieabschlag", () => {
    for (const drive of ["elektro", "hybrid"] as const) {
      expect(hint(drive, 4_500_000, "2031-01-01", 100)).toBeUndefined();
      expect(hint(drive, 4_500_000, "2031-01-01", 50)).toBe("Haben schlägt 1 % vor. Die Begünstigung gilt für Anschaffungen bis Ende 2030.");
    }
  });

  it("hält Zahl und Prozentzeichen in einer Zeile zusammen", () => {
    expect(rateHint("verbrenner", 4_500_000, { acquisitionDate: "2026-03-15", openingDate: "", disposalDate: "", privateUseDate: null }, 50)).toBe(
      "Für einen Verbrenner gilt 1\u00a0%.",
    );
  });

  it("verwendet am Feld dasselbe Lieferdatum wie beim Speichern einer Beleganlage", () => {
    const auto = { acquisitionDate: "2024-01-02", privateUseDate: "2023-12-29", openingDate: "", disposalDate: "" };
    expect(rateHint("elektro", 6_500_000, auto, 50)).toBeUndefined();
    expect(rateHint("elektro", 6_500_000, auto, 25)).toContain("über 60.000\u00a0€");
  });

  it("steht nicht, wo der Satz dem Vorschlag folgt, und nicht ohne Anschaffungsdatum", () => {
    expect(hint("verbrenner", 4_500_000, "2026-03-15", 100)).toBeUndefined();
    expect(hint("elektro", 4_500_000, "2018-03-15", 100)).toBeUndefined();
    expect(hint("hybrid", 4_500_000, "2018-03-15", 100)).toBeUndefined();
    expect(hint("elektro", 4_500_000, "2020-06-01", 25)).toBeUndefined();
    // Preisgrenze 70.000 € für Anschaffungen 2024 bis Juni 2025
    expect(hint("elektro", 8_000_000, "2024-05-01", 50)).toBeUndefined();
    expect(hint("elektro", 4_500_000, "", 50)).toBeUndefined();
  });

  it("nennt bei Abweichung den Vorschlag und den Grund", () => {
    expect(hint("verbrenner", 4_500_000, "2026-03-15", 50)).toBe("Für einen Verbrenner gilt 1 %.");
    expect(hint("elektro", 4_500_000, "2020-06-01", 50)).toBe("Für ein Elektroauto bis 60.000\u00a0€ Listenpreis gilt 0,25 %.");
    expect(hint("elektro", 12_000_000, "2025-08-01", 25)).toBe("Für ein Elektroauto über 100.000\u00a0€ Listenpreis gilt 0,5 %.");
    // Ohne Listenpreis ist offen, ob 0,25 % oder 0,5 % gilt
    expect(hint("elektro", null, "2020-06-01", 50)).toBeUndefined();
  });

  it("sagt, dass mit dem Bruchteil vor 2019 die Batteriefelder wegfallen (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG)", () => {
    expect(hint("elektro", 4_500_000, "2018-03-15", 50)).toBe(
      "Für ein Elektroauto, angeschafft 2018, gilt 1 %: 0,5 % und 0,25 % gibt es erst für Anschaffungen ab 2019, den Batterieabschlag nur mit 1 %.",
    );
    expect(hint("hybrid", null, "2018-03-15", 50)).toBe(
      "Für einen Plug-in-Hybrid, angeschafft 2018, gilt 1 %: 0,5 % gibt es erst für Anschaffungen ab 2019, den Batterieabschlag nur mit 1 %.",
    );
  });

  it("berücksichtigt den Abgang 2019 und den ersten Tag in Haben beim Übergang zum Viertelansatz", () => {
    expect(hint("elektro", 6_000_000, "2019-01-01", 50, "", "2019-12-31")).toBeUndefined();
    expect(hint("elektro", 6_000_000, "2019-01-01", 25, "", "2019-12-31")).toBe("Für 2019 gilt 0,5 %. Den Viertelansatz gibt es erst ab 2020.");
    expect(hint("elektro", 6_000_000, "2019-01-01", 50, "", "2020-01-01")).toBe(
      "Für 2019 gilt 0,5 %, ab 2020 gilt 0,25 %. Der Satz wechselt nicht automatisch.",
    );
    expect(hint("elektro", 6_000_000, "2019-01-01", 25, "2020-01-01")).toBeUndefined();
    expect(hint("elektro", 6_000_001, "2019-01-01", 50)).toBeUndefined();
  });

  it("sagt, dass die Batteriefelder mit 1 % nach einem geänderten Anschaffungsdatum wegfallen", () => {
    expect(hint("elektro", 4_500_000, "2019-03-15", 100, "2026-01-01")).toBe(
      "Für ein Elektroauto bis 60.000\u00a0€ Listenpreis gilt 0,25 %; 1 % und den Batterieabschlag gibt es nur für Anschaffungen vor 2019.",
    );
    expect(hint("hybrid", 4_500_000, "2023-02-01", 100)).toBe(`${bedingung} Den Batterieabschlag gibt es nur für Anschaffungen vor 2023.`);
  });

  it("nennt beim Plug-in-Hybrid ab 2019 die Bedingung für 0,5 % (#3132), auch mit 1 %, denn dort ist die Abweichung gewollt, und mit 0,25 % den Grund", () => {
    expect(hint("hybrid", 4_500_000, "2020-06-01", 50)).toBe(bedingung);
    expect(hint("hybrid", 4_500_000, "2020-06-01", 100)).toBe(bedingung);
    expect(hint("hybrid", 4_500_000, "2020-06-01", 25)).toBe(`0,25 % gibt es nur für Elektroautos. ${bedingung} Den Batterieabschlag gibt es nur mit 1 %.`);
    expect(hint("hybrid", 4_500_000, "2023-02-01", 25)).toBe(`0,25 % gibt es nur für Elektroautos. ${bedingung}`);
  });

  it("sagt beim Plug-in-Hybrid von 2019 bis 2022 mit 0,25 %, dass die Batteriefelder wegfallen, die es mit 1 % gäbe (Review #3153)", () => {
    // Angeschafft vor 2023 bekommt der Hybrid mit 1 % den Batterieabschlag (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG), mit 0,25 % nicht
    expect(batteryOffered("hybrid", 100, "2020-06-01")).toBe(true);
    expect(batteryOffered("hybrid", 25, "2020-06-01")).toBe(false);
    expect(hint("hybrid", 4_500_000, "2020-06-01", 25)).toContain("Batterieabschlag");
  });

  it("nennt vor 2019 das Jahr der Anschaffung, nicht immer 2018 (Review #3153, Gegenprobe)", () => {
    expect(hint("elektro", 4_500_000, "2016-05-01", 25)).toBe(
      "Für ein Elektroauto, angeschafft 2016, gilt 1 %: 0,5 % und 0,25 % gibt es erst für Anschaffungen ab 2019, den Batterieabschlag nur mit 1 %.",
    );
    expect(hint("hybrid", 4_500_000, "2017-11-30", 50)).toMatch(/^Für einen Plug-in-Hybrid, angeschafft 2017, gilt 1 %:/);
  });

  it("nennt beim Plug-in-Hybrid ab 2023 mit 0,5 % nur die Bedingung, keinen Satz zum Batterieabschlag (Review #3153, Runde 2, Gegenprobe)", () => {
    // 0,5 % ist der Vorschlag; den Batterieabschlag nennt der Hinweis ab 2023 nur, wo 1 % eingestellt ist (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 EStG)
    expect(hint("hybrid", 4_500_000, "2023-02-01", 50)).toBe(bedingung);
    expect(hint("hybrid", 6_500_000, "2025-09-01", 50)).toBe(bedingung);
  });
});
