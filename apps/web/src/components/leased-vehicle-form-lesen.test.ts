import { describe, expect, it } from "vitest";
import { leasedVehicleState, type LeasedVehicleValues, readLeasedVehicle } from "./leased-vehicle-form-lesen.ts";

// Listenpreise, deren Bruchteil schon auf volle 100 € aufgeht: gleich, ob vor oder nach dem Bruchteil abgerundet wird (#3123)
const wagen: LeasedVehicleValues = {
  name: "Leasingwagen",
  listPrice: 8_000_000,
  drive: "elektro",
  rate: 25,
  vat: true,
  leaseStart: "2025-07-15",
  openingDate: null,
  leaseEnd: null,
  note: "",
};

const neu = (patch: Partial<ReturnType<typeof leasedVehicleState>>) => ({ ...leasedVehicleState(null), ...patch });

describe("readLeasedVehicle", () => {
  it("schlägt bei Leasing nur 2019 die Hälfte vor und überschreibt einen gewählten Satz nicht", () => {
    const auto = neu({ leaseStart: "2019-01-01", leaseEnd: "2019-12-31", listPrice: "60.000,00", drive: "elektro" });
    expect(readLeasedVehicle(auto).suggestion).toBe(50);
    expect(readLeasedVehicle({ ...auto, openingDate: "2020-01-01", leaseEnd: "" }).suggestion).toBe(25);
    expect(readLeasedVehicle({ ...auto, rate: 25, rateTouched: true }).rate).toBe(25);
  });

  it("gibt die gespeicherten Werte unverändert zurück, auch einen Satz abseits des Vorschlags", () => {
    const gespeichert = { ...wagen, rate: 100 as const, openingDate: "2026-01-01", leaseEnd: "2026-06-30", note: "R-AB 123" };
    const { values, errors, suggestion } = readLeasedVehicle(leasedVehicleState(gespeichert));
    expect(Object.values(errors).every((e) => e === null)).toBe(true);
    expect(suggestion).toBe(25);
    expect(values).toEqual(gespeichert);
  });

  it("schlägt den Satz nach dem Beginn des Leasings vor (BMF 05.11.2021, Rdnr. 21)", () => {
    // 80.000 €: bis Juni 2025 über der Grenze von 70.000 €, danach unter 100.000 €
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-06-30" })).rate).toBe(50);
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-01" })).rate).toBe(25);
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-01", drive: "verbrenner" })).rate).toBe(100);
    // Von Hand gewählt bleibt der Satz
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-01", rate: 100, rateTouched: true })).rate).toBe(100);
  });

  it("nennt den Vorschlag erst mit Listenpreis und Beginn, der Satz steht schon davor (Review #3143)", () => {
    expect(readLeasedVehicle(neu({})).suggestion).toBeNull();
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00" })).suggestion).toBeNull();
    expect(readLeasedVehicle(neu({ leaseStart: "2025-07-01" })).suggestion).toBeNull();
    expect(readLeasedVehicle(neu({})).rate).toBe(100);
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-01" })).suggestion).toBe(25);
  });

  it("rechnet den Monat wie beim Firmenwagen", () => {
    const { monthly } = readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-15" }));
    expect(monthly).toMatchObject({ withdrawal: 20_000, vatBase: 64_000, vat: 12_160 });
    expect(readLeasedVehicle(neu({ listPrice: "80.000,00", leaseStart: "2025-07-15", vat: false })).monthly).toMatchObject({ withdrawal: 20_000, vat: 0 });
  });

  it("meldet jedes fehlende Feld und speichert nichts", () => {
    const { values, errors, monthly } = readLeasedVehicle(neu({ name: "  " }));
    expect(values).toBeNull();
    expect(monthly).toBeNull();
    expect(errors).toEqual({
      name: "Trag eine Bezeichnung ein.",
      listPrice: "Trag den Bruttolistenpreis ein, etwa 45.000,00.",
      leaseStart: "Wähle den Beginn des Leasings.",
      openingDate: null,
      leaseEnd: null,
    });
  });

  it("lehnt ein Ende vor dem Beginn ab; ein leeres Ende ist null", () => {
    const fertig = { name: "Wagen", listPrice: "80.000,00", leaseStart: "2026-03-01" };
    expect(readLeasedVehicle(neu({ ...fertig, leaseEnd: "2026-02-28" })).errors.leaseEnd).toBe("Das Ende liegt vor dem Beginn.");
    expect(readLeasedVehicle(neu({ ...fertig, leaseEnd: "2026-03-01" })).values?.leaseEnd).toBe("2026-03-01");
    expect(readLeasedVehicle(neu(fertig)).values?.leaseEnd).toBeNull();
  });

  it("„In Haben ab“: leer ist null, sonst ein Monatserster nach „Leasing ab“; der Satz bleibt nach „Leasing ab“", () => {
    // Seit Mai 2023: 80.000 € lagen über der Grenze von 60.000 € bis Ende 2023, also 0,5 %
    const alt = { name: "Wagen", listPrice: "80.000,00", leaseStart: "2023-05-15" };
    expect(readLeasedVehicle(neu(alt)).values?.openingDate).toBeNull();
    const ab2025 = readLeasedVehicle(neu({ ...alt, openingDate: "2025-01-01" }));
    expect(ab2025.values).toMatchObject({ openingDate: "2025-01-01", rate: 50 });
    expect(readLeasedVehicle(neu({ ...alt, openingDate: "2025-01-15" })).errors.openingDate).toBe("„In Haben ab“ ist ein Monatserster.");
    expect(readLeasedVehicle(neu({ ...alt, openingDate: "2023-05-01" })).errors.openingDate).toBe(
      "„In Haben ab“ liegt nach „Leasing ab“; sonst lass das Feld leer.",
    );
    expect(readLeasedVehicle(neu({ ...alt, openingDate: "2025-01-01", leaseEnd: "2024-12-31" })).errors.leaseEnd).toBe("Das Ende liegt vor „In Haben ab“.");
    // Wie der Server (leasedVehicleDateIssues): Ist „In Haben ab“ falsch, meldet das Ende nichts dazu (Review #3143)
    expect(readLeasedVehicle(neu({ ...alt, openingDate: "2025-01-15", leaseEnd: "2025-01-10" })).errors.leaseEnd).toBeNull();
  });

  it("meldet „Leasing ab“ nach 2100 am Feld, leer fragt es weiter nach dem Beginn (#3804)", () => {
    const spaet = readLeasedVehicle({ ...leasedVehicleState(wagen), leaseStart: "9999-05-01" });
    expect(spaet.errors.leaseStart).toBe("Wähle einen Tag bis zum 31.12.2100.");
    expect(spaet.values).toBeNull();
    expect(readLeasedVehicle({ ...leasedVehicleState(wagen), leaseStart: "" }).errors.leaseStart).toBe("Wähle den Beginn des Leasings.");
  });
});
