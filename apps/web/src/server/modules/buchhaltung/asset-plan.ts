import type { ScheduleAsset } from "@haben/core";
import type { Asset } from "./assets.ts";

/** Plan einer Anlage; `beginnMonat` ist der Beginn des Wirtschaftsjahres der Firma (#2880), die Jahre im Plan Wirtschaftsjahre */
export function scheduleInput(asset: Asset, { beginnMonat, herabsetzung = 0 }: { beginnMonat: number; herabsetzung?: number | undefined }): ScheduleAsset {
  return {
    beginnMonat,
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
