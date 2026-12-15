import {
  type AssetMethod,
  type PrivateUse,
  ELEKTRO_NUR_EINZELUNTERNEHMEN,
  elektroAvailable,
  maxDegressiveRate,
  PRIVATE_USE_RATE_LABELS,
  type Rechtsform,
  suggestedPrivateUseRate,
  usesUsefulLife,
} from "@haben/core";
import type { Asset } from "./assets.ts";

/*
 * Regeln für Abschreibung und Privatnutzung beim Anlegen und Ändern einer Anlage (docs/anlagen.md).
 * Die Rechnung selbst steht in @haben/core (afa.ts, private-use.ts).
 */

/**
 * Felder, die nur zu bestimmten Methoden gehören: Nutzungsdauer bei linear und degressiv, Satz und Wechsel nur bei
 * degressiv. Ohne Satz gilt bei degressiv der Höchstsatz für Anschaffungsdatum und Nutzungsdauer.
 */
export function methodValues(
  method: AssetMethod,
  v: { acquisitionDate: string; usefulLifeMonths?: number | null; degressiveRate?: number | null; linearFromYear?: number | null },
) {
  const usefulLifeMonths = usesUsefulLife(method) ? (v.usefulLifeMonths ?? null) : null;
  const degressive = method === "degressiv";
  const maxRate = degressive && usefulLifeMonths ? maxDegressiveRate(v.acquisitionDate, usefulLifeMonths) : null;
  return {
    usefulLifeMonths,
    degressiveRate: degressive ? (v.degressiveRate ?? maxRate) : null,
    linearFromYear: degressive ? (v.linearFromYear ?? null) : null,
  };
}

/**
 * Wechsel von der degressiven zur linearen AfA nach der ersten Buchung (§ 7 Abs. 3 Satz 1 EStG): nur in ein Jahr ohne
 * gebuchte AfA, und ein schon gebuchter Wechsel bleibt (Satz 3: kein Zurück). Der Trigger haben_reject_booked_asset
 * prüft dasselbe. null: zulässig.
 */
export function switchToLinearProblem(
  asset: { method: AssetMethod; linearFromYear: number | null },
  year: number | null,
  lastBooked: number | null,
): string | null {
  if (asset.method !== "degressiv") return "Den Wechsel zur linearen AfA gibt es nur bei der degressiven.";
  if (lastBooked === null) return null;
  if (asset.linearFromYear !== null && asset.linearFromYear <= lastBooked) {
    return `Die AfA ist seit ${asset.linearFromYear} linear gebucht; zurück zur degressiven geht nicht.`;
  }
  if (year !== null && year <= lastBooked) return `Für ${lastBooked} ist die AfA schon gebucht; der Wechsel geht frühestens ${lastBooked + 1}.`;
  return null;
}

/**
 * § 7 Abs. 2a EStG gilt nur für Elektrofahrzeuge; ist der Antrieb bei der Privatnutzung erfasst, muss er passen. In GmbH
 * und UG bietet Haben die Staffel nicht an (elektroAvailable in @haben/core).
 */
export function elektroIssues(asset: { method: AssetMethod; privateUse: PrivateUse | null }, rechtsform: Rechtsform): string[] {
  if (asset.method !== "elektro") return [];
  if (!elektroAvailable(rechtsform)) return [ELEKTRO_NUR_EINZELUNTERNEHMEN];
  return asset.privateUse && asset.privateUse.vehicle !== "fahrrad" && asset.privateUse.drive !== "elektro"
    ? ["AfA nach § 7 Abs. 2a EStG nur für reine Elektrofahrzeuge"]
    : [];
}

/**
 * Nur beim reinen Elektroauto bestimmen Anschaffung und Listenpreis den Satz. Bei Plug-in-Hybriden fehlen CO₂-Ausstoß
 * und Reichweite (§ 6 Abs. 1 Nr. 4 Satz 2 Nr. 1 bis 5 EStG, Preisgrenzen nach § 52 Abs. 12 Satz 4 bis 6 EStG).
 */
export function privateUseRateIssues(
  asset: Pick<Asset, "privateUse" | "acquisitionDate" | "openingDate" | "disposalDate">,
  acquisitionDate = asset.acquisitionDate,
): string[] {
  const { privateUse, openingDate, disposalDate } = asset;
  if (!privateUse || privateUse.vehicle === "fahrrad" || privateUse.drive !== "elektro" || acquisitionDate >= "2031-01-01") return [];
  const suggestion = suggestedPrivateUseRate(privateUse.drive, privateUse.listPrice, acquisitionDate);
  // Das Viertel gilt erst ab 2020 (§ 52 Abs. 12 Satz 4 EStG, BMF vom 05.11.2021, Rdnr. 12, Beispiel 5).
  // Umfasst die Anlage beide Zeiträume, ist nur 1 % eindeutig falsch.
  const includes2019 = suggestion === 25 && acquisitionDate < "2020-01-01" && (openingDate ?? asset.acquisitionDate) < "2020-01-01";
  if (includes2019 && (!disposalDate || disposalDate >= "2020-01-01")) {
    return privateUse.rate === 100 ? ["Für dieses Elektroauto gelten 2019 monatlich 0,5 % und ab 2020 monatlich 0,25 %"] : [];
  }
  const rate = includes2019 ? 50 : suggestion;
  return privateUse.rate === rate ? [] : [`Für dieses Elektroauto gilt ein Satz von ${PRIVATE_USE_RATE_LABELS[rate]} je Monat`];
}
