import { nutztHandelsplan, type BwaAnlagenJahr, type BwaFahrzeugJahr, wirtschaftsjahrNummer } from "@haben/core";
import { asc } from "drizzle-orm";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { withdrawalForYear } from "./asset-entnahme.ts";
import { kleinunternehmerInYear } from "./asset-kleinunternehmer.ts";
import { bookedYears, privateUseForYear } from "./assets.ts";
import { withAdditions } from "./asset-nachtrag.ts";
import { scheduleOf } from "./asset-plan.ts";
import { iabHerabsetzungen } from "./iab.ts";
import { vehicleBookedYears, vehicleUseForYear } from "./leased-vehicles.ts";

/*
 * Das Anlagenverzeichnis für die BWA (#1635): je Anlage und Jahr der Plan, ob gebucht ist, Privatnutzung und Entnahme.
 * Verteilt wird in @haben/core (bwa-afa.ts). Wie beim Buchen und in der EÜR rechnet das Einzelunternehmen steuerlich
 * (Sonder-AfA, IAB-Herabsetzung), GmbH und UG handelsrechtlich.
 */

export async function anlagenFuerBwa(jahre: readonly number[], q: Db | Tx = db): Promise<BwaAnlagenJahr[]> {
  const assets = await withAdditions(q, await q.select().from(schema.assets).orderBy(asc(schema.assets.acquisitionDate), asc(schema.assets.name)));
  if (assets.length === 0) return [];
  const ids = assets.map((a) => a.id);
  const gebucht = await bookedYears(ids, q);
  const company = await loadCompany(q);
  const tax = !nutztHandelsplan(company.rechtsform);
  const beginnMonat = company.wirtschaftsjahrBeginn;
  const minderungen = tax ? await iabHerabsetzungen(ids, q) : new Map<string, number>();
  const ergebnis: BwaAnlagenJahr[] = [];
  for (const jahr of jahre) {
    const kleinunternehmer = await kleinunternehmerInYear(jahr, q);
    for (const asset of assets) {
      const row = scheduleOf(asset, jahr, { beginnMonat, tax, herabsetzung: minderungen.get(asset.id) }).find((r) => r.year === jahr);
      const ohne = scheduleOf(asset, jahr, { beginnMonat, tax }).find((r) => r.year === jahr);
      const privat = privateUseForYear(asset, jahr, kleinunternehmer);
      const entnahme = withdrawalForYear(asset, jahr, kleinunternehmer);
      const istGebucht = gebucht.get(asset.id)?.includes(jahr) ?? false;
      ergebnis.push({
        id: asset.id,
        name: asset.name,
        kind: asset.kind,
        method: asset.method,
        acquisitionDate: asset.acquisitionDate,
        openingDate: asset.openingDate,
        disposalDate: asset.disposalDate,
        usefulLifeMonths: asset.usefulLifeMonths,
        jahr,
        beginnMonat,
        gebucht: istGebucht,
        afa: row?.depreciation ?? 0,
        afaOhneHerabsetzung: ohne?.depreciation ?? 0,
        sonderAfa: row?.specialDepreciation ?? 0,
        restbuchwert: row?.disposal ?? 0,
        privatnutzung: (privat?.months ?? []).map((monat, i) => ({ monat, entnahme: privat!.byMonth[i]!.withdrawal, ust: privat!.byMonth[i]!.vat })),
        additions: asset.additions.filter((a) => wirtschaftsjahrNummer(a.date, beginnMonat) === jahr),
        entnahme: entnahme ? { wert: entnahme.value, ust: entnahme.umsatz.vat } : null,
      });
    }
  }
  return ergebnis;
}

/** Gemietete und geleaste Fahrzeuge für die BWA (#3085): je Jahr die Privatnutzung je Monat und ob sie gebucht ist */
export async function fahrzeugeFuerBwa(jahre: readonly number[], q: Db | Tx = db): Promise<BwaFahrzeugJahr[]> {
  const vehicles = await q.select().from(schema.leasedVehicles).orderBy(asc(schema.leasedVehicles.leaseStart), asc(schema.leasedVehicles.name));
  if (vehicles.length === 0) return [];
  const gebucht = await vehicleBookedYears(q);
  const ergebnis: BwaFahrzeugJahr[] = [];
  for (const jahr of jahre) {
    const kleinunternehmer = await kleinunternehmerInYear(jahr, q);
    for (const vehicle of vehicles) {
      const use = vehicleUseForYear(vehicle, jahr, kleinunternehmer);
      ergebnis.push({
        id: vehicle.id,
        name: vehicle.name,
        jahr,
        gebucht: gebucht.get(vehicle.id)?.includes(jahr) ?? false,
        privatnutzung: use.months.map((monat, i) => ({ monat, entnahme: use.byMonth[i]!.withdrawal, ust: use.byMonth[i]!.vat })),
      });
    }
  }
  return ergebnis;
}
