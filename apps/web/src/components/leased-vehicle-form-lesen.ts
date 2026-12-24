import {
  amountError,
  type CarDrive,
  type CarPrivateUse,
  formatDecimal,
  parseEuro,
  type PrivateUseRate,
  privateUseMonth,
  privateUseRateForAsset,
  leasedVehicleDateIssues,
} from "@haben/core";

/*
 * Stand des Formulars für ein gemietetes oder geleastes Fahrzeug (LeasedVehicleForm.tsx, #3085) und was daraus folgt:
 * Satzvorschlag ab „Leasing ab“, Betrag je Monat, Fehler je Feld und die Werte zum Speichern. Ohne React, damit es sich
 * für sich prüfen lässt.
 */

export interface LeasedVehicleValues {
  name: string;
  listPrice: number;
  drive: CarDrive;
  rate: PrivateUseRate;
  vat: boolean;
  leaseStart: string;
  openingDate: string | null;
  leaseEnd: string | null;
  note: string;
}

/** Bearbeitbarer Stand; der Listenpreis als getippter Text, leere Tage als "" */
export type LeasedVehicleState = Omit<LeasedVehicleValues, "listPrice" | "openingDate" | "leaseEnd"> & {
  listPrice: string;
  openingDate: string;
  leaseEnd: string;
  rateTouched: boolean;
};

export type LeasedVehicleErrorKey = "name" | "listPrice" | "leaseStart" | "openingDate" | "leaseEnd";

export function leasedVehicleState(initial: LeasedVehicleValues | null): LeasedVehicleState {
  return {
    name: initial?.name ?? "",
    listPrice: initial ? formatDecimal(initial.listPrice) : "",
    drive: initial?.drive ?? "elektro",
    rate: initial?.rate ?? 25,
    // Ein gespeicherter Satz bleibt, auch wenn der Vorschlag heute ein anderer wäre
    rateTouched: initial !== null,
    vat: initial?.vat ?? true,
    leaseStart: initial?.leaseStart ?? "",
    openingDate: initial?.openingDate ?? "",
    leaseEnd: initial?.leaseEnd ?? "",
    note: initial?.note ?? "",
  };
}

/** Alles, was das Formular aus dem Stand braucht; `values` ist null, solange ein Feld nicht stimmt */
export function readLeasedVehicle(v: LeasedVehicleState) {
  const listPrice = parseEuro(v.listPrice);
  // Satz nach Antrieb, Listenpreis und Beginn des Leasings (BMF 05.11.2021, Rdnr. 21), bis er von Hand gewählt wurde
  const { suggestion } = privateUseRateForAsset(v.drive, listPrice ?? 0, {
    acquisitionDate: v.leaseStart,
    openingDate: v.openingDate,
    disposalDate: v.leaseEnd,
  });
  const rate = v.rateTouched ? v.rate : suggestion;
  const use: CarPrivateUse | null = listPrice !== null && listPrice > 0 ? { listPrice, drive: v.drive, rate, vat: v.vat } : null;
  // Dieselbe Prüfung wie auf dem Server (leased-vehicle-schema.ts)
  const dates = leasedVehicleDateIssues({ leaseStart: v.leaseStart, openingDate: v.openingDate, leaseEnd: v.leaseEnd });
  const errors: Record<LeasedVehicleErrorKey, string | null> = {
    name: v.name.trim() === "" ? "Trag eine Bezeichnung ein." : null,
    listPrice: use ? null : amountError("den Bruttolistenpreis", 4_500_000),
    ...dates,
    leaseStart: v.leaseStart ? dates.leaseStart : "Wähle den Beginn des Leasings.",
  };
  const valid = Object.values(errors).every((e) => e === null);
  const values: LeasedVehicleValues | null =
    valid && use
      ? {
          name: v.name.trim(),
          listPrice: use.listPrice,
          drive: v.drive,
          rate,
          vat: v.vat,
          leaseStart: v.leaseStart,
          openingDate: v.openingDate || null,
          leaseEnd: v.leaseEnd || null,
          note: v.note,
        }
      : null;
  // „(Vorschlag)“ erst, wenn Listenpreis und Beginn feststehen; vorher hinge er an Angaben, die noch fehlen
  const known = (listPrice ?? 0) > 0 && v.leaseStart !== "";
  return { suggestion: known ? suggestion : null, rate, monthly: use ? privateUseMonth(use) : null, errors, values };
}
