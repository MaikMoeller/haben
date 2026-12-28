import { turnoverForYear } from "@haben/core";
import { db, type Db, type Tx } from "../../db/index.ts";
import { nativeTurnoverItems } from "./gesamtumsatz-zahlungen.ts";
import type { GesamtumsatzItem, GesamtumsatzResult } from "./gesamtumsatz-quellen.ts";
import { legacyTurnoverItems } from "./gesamtumsatz-altbestand.ts";
import { journalTurnoverItems } from "./gesamtumsatz-journal.ts";
import { privateUseForMonth, vehiclePrivateUseForMonth } from "../buchhaltung/index.ts";
import { tripLogPrivateUseByMonth } from "../fahrtenbuch/index.ts";

export type { GesamtumsatzItem, GesamtumsatzResult } from "./gesamtumsatz-quellen.ts";

/** Privatnutzung als Umsatz je Monat: Fahrzeuge im Anlagenverzeichnis, gemietete oder geleaste (#3085) und nach dem Fahrtenbuch gebuchte (#1092) */
async function privateUseItems(year: number, q: Db | Tx): Promise<GesamtumsatzItem[]> {
  const monate = Array.from({ length: 12 }, (_, i) => i + 1);
  const [assets, vehicles] = await Promise.all([
    Promise.all(monate.map((month) => privateUseForMonth(year, month, q))),
    Promise.all(monate.map((month) => vehiclePrivateUseForMonth(year, month, q))),
  ]);
  const tripLog = await tripLogPrivateUseByMonth(year, q);
  const item = (month: number, sourceId: string, label: string, net: number): GesamtumsatzItem => ({
    source: "privateUse",
    sourceId,
    label,
    occurredOn: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
    gross: null,
    net,
    basisSource: "derived",
    classification: { kind: "domestic" },
  });
  return [
    ...assets.flatMap((rows, i) => rows.map((a) => ({ ...item(i + 1, `${a.assetId}:${i + 1}`, a.name, a.base), assetId: a.assetId }))),
    ...vehicles.flatMap((rows, i) => rows.map((v) => item(i + 1, `fahrzeug:${v.vehicleId}:${i + 1}`, v.name, v.base))),
    ...monate.flatMap((month) => tripLog(month).map((t) => item(month, `fahrtenbuch:${t.tripVehicleId}:${month}`, t.name, t.base))),
  ];
}

export async function gesamtumsatzForYear(year: number, q: Db | Tx = db, throughDate?: string): Promise<GesamtumsatzResult> {
  turnoverForYear(year, [], throughDate);
  const groups = await Promise.all([nativeTurnoverItems(year, q), legacyTurnoverItems(year, q), journalTurnoverItems(year, q), privateUseItems(year, q)]);
  const items = groups.flat();
  const result = turnoverForYear(year, items, throughDate);
  return {
    ...result,
    items: result.items.map((item, i) => ({
      ...items[i]!,
      ...item,
      reason: item.decision === "unknown" && items[i]!.uncertainty ? items[i]!.uncertainty! : item.reason,
    })),
  };
}
