import type { ScheduleAsset } from "@haben/core";
import type { Asset } from "./assets.ts";

export function scheduleInput(asset: Asset, herabsetzung = 0): ScheduleAsset {
  return {
    acquisitionDate: asset.acquisitionDate,
    cost: asset.cost - herabsetzung,
    method: asset.method,
    kind: asset.kind,
    usefulLifeMonths: asset.usefulLifeMonths,
    degressiveRate: asset.degressiveRate,
    linearFromYear: asset.linearFromYear,
    memoValue: asset.memoValue,
    opening: asset.openingDate ? { date: asset.openingDate, bookValue: asset.openingBookValue! } : null,
    disposalDate: asset.disposalDate,
  };
}
