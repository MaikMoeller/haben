import { describe, expect, it } from "vitest";
import { leasedVehicleInputSchema } from "./leased-vehicle-schema.ts";

const wagen = {
  name: "Leasingwagen",
  listPrice: 8_000_000,
  drive: "elektro",
  rate: 50,
  vat: true,
  leaseStart: "2023-05-15",
  openingDate: null,
  leaseEnd: null,
  note: "",
};

const fehler = (patch: Record<string, unknown>) => leasedVehicleInputSchema.safeParse({ ...wagen, ...patch }).error?.issues.map((i) => [i.path[0], i.message]);

describe("leasedVehicleInputSchema (#3085)", () => {
  it("„In Haben ab“ ist leer oder ein Monatserster nach „Leasing ab“, das Ende liegt nicht davor", () => {
    expect(fehler({})).toBeUndefined();
    expect(fehler({ openingDate: "2025-01-01", leaseEnd: "2025-01-31" })).toBeUndefined();
    expect(fehler({ openingDate: "2025-01-15" })).toEqual([["openingDate", "„In Haben ab“ ist ein Monatserster."]]);
    expect(fehler({ openingDate: "2023-05-01" })).toEqual([["openingDate", "„In Haben ab“ liegt nach „Leasing ab“; sonst lass das Feld leer."]]);
    expect(fehler({ openingDate: "2025-01-01", leaseEnd: "2024-12-31" })).toEqual([["leaseEnd", "Das Ende liegt vor „In Haben ab“."]]);
  });

  it("„Leasing ab“ reicht bis Ende 2100 (#3804)", () => {
    expect(fehler({ leaseStart: "2100-12-31" })).toBeUndefined();
    expect(fehler({ leaseStart: "9999-05-01" })).toEqual([["leaseStart", "Wähle einen Tag bis zum 31.12.2100."]]);
  });
});
