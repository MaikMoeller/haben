import { monthsOfPeriod, type VatPeriod } from "@haben/core";
import type { Db, Tx } from "../../db/index.ts";
import { assetWithdrawalsByMonth, privateUseByMonth, vehiclePrivateUseByMonth } from "../buchhaltung/index.ts";
import { tripLogPrivateUseByMonth } from "../fahrtenbuch/index.ts";
import type { RevenueSource } from "./vat-figures.ts";

/**
 * Unentgeltliche Wertabgaben aus dem Anlagenverzeichnis, je im Monat der Leistung, auch bei Ist-Versteuerung (§ 13 Abs. 1
 * Nr. 2 UStG): die private Kfz-Nutzung (Kz 81), auch gemieteter und geleaster Fahrzeuge (#3085), und entnommene Anlagen (#1970), regelbesteuert in Kz 81, als
 * Kleinunternehmer steuerfrei in Kz 48 (umsaetze-nach-leistung.ts). Das Journal bucht beides erst mit der AfA des Jahres.
 * Den Privatanteil nach dem Fahrtenbuch (#1092) gibt es erst mit seiner Buchung; er kommt trotzdem aus dem Nebenbuch, weil
 * die Bemessungsgrundlage über der gebuchten Entnahme liegen kann.
 */
export async function entnahmeQuellen(period: VatPeriod, q: Db | Tx): Promise<RevenueSource[]> {
  return (await entnahmeQuellenImJahr(period.year, q))(period);
}

/** `entnahmeQuellen` für die Zeiträume eines Jahres: liest Anlagen und Fahrzeuge einmal (#3925) */
export async function entnahmeQuellenImJahr(year: number, q: Db | Tx): Promise<(period: VatPeriod) => RevenueSource[]> {
  const privateUse = await privateUseByMonth(year, q);
  const vehiclePrivateUse = await vehiclePrivateUseByMonth(year, q);
  const tripLogPrivateUse = await tripLogPrivateUseByMonth(year, q);
  const withdrawals = await assetWithdrawalsByMonth(year, q);
  return (period) =>
    monthsOfPeriod(period).flatMap(({ month }) => {
      const lastDay = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
      const uses = [...privateUse(month), ...vehiclePrivateUse(month), ...tripLogPrivateUse(month)];
      return [
        ...uses.map(
          ({ name, ...use }): RevenueSource => ({
            type: "entnahme",
            date: lastDay,
            invoiceId: "",
            number: "Privatnutzung",
            customer: name,
            treatment: "regulaer",
            rate: 1900,
            ...use,
          }),
        ),
        ...withdrawals(month).map((entnahme): RevenueSource => {
          const kleinunternehmer = entnahme.steuer === "kleinunternehmer";
          return {
            type: "entnahme",
            date: entnahme.date,
            invoiceId: "",
            assetId: entnahme.assetId,
            number: "Entnahme",
            customer: entnahme.name,
            treatment: kleinunternehmer ? "kleinunternehmer" : "regulaer",
            rate: kleinunternehmer ? 0 : 1900,
            base: entnahme.base,
            tax: entnahme.vat,
          };
        }),
      ];
    });
}
