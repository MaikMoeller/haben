import { describe, expect, it } from "vitest";
import type { AssetFormValues } from "./AssetForm.tsx";
import { assetState, readAsset } from "./asset-form-lesen.ts";

/*
 * TDD-Review #3139 (#3132): Eine getippte Kapazität gehört zur Privatnutzung. Nimmt jemand das Häkchen „Auch privat
 * genutzt“ wieder heraus oder wechselt die Art weg vom Fahrzeug, darf eine unlesbare Kapazität das Speichern nicht aufhalten.
 */
const zoe: AssetFormValues = {
  name: "Renault Zoe",
  kind: "kfz",
  method: "linear",
  acquisitionDate: "2018-03-15",
  cost: 3_000_000,
  usefulLifeMonths: 120,
  degressiveRate: null,
  linearFromYear: null,
  memoValue: false,
  openingDate: "",
  openingBookValue: 0,
  kost1Id: null,
  kost2Id: null,
  disposalDate: null,
  disposalWithdrawal: null,
  privateUse: null,
  note: "",
};

describe("readAsset: Batterie ohne Privatnutzung (Review #3139)", () => {
  const getippt = { ...assetState(zoe), listPrice: "45.000,00", drive: "elektro" as const, batteryCapacity: "25,4 kWh" };

  it("ohne Häkchen hält sie das Speichern nicht auf und geht nicht mit", () => {
    const gelesen = readAsset({ ...getippt, privateUsed: false }, false);
    expect(gelesen.errors.batteryCapacity).toBeNull();
    expect(gelesen.errors.firstRegistration).toBeNull();
    expect(gelesen.values).toEqual(zoe);
  });
});
