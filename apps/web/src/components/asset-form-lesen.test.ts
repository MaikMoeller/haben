import { describe, expect, it } from "vitest";
import type { AssetFormValues } from "./AssetForm.tsx";
import { assetState, readAsset } from "./asset-form-lesen.ts";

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

  it("verlangt bei Privatnutzung einen Listenpreis", () => {
    const { values, errors } = readAsset({ ...assetState(pkw), privateUsed: true, listPrice: "" }, false);
    expect(values).toBeNull();
    expect(errors.listPrice).not.toBeNull();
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
