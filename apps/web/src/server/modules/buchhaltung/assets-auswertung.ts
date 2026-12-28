import {
  costUntil,
  iabAnlagenueberleitung,
  nutztHandelsplan,
  wirtschaftsjahrNummer,
  wirtschaftsjahrZu,
  type EuerDepreciation,
  type EuerWithdrawals,
} from "@haben/core";
import { db, schema, type Db, type Tx } from "../../db/index.ts";
import { type Company, loadCompany, wirtschaftsjahrEinstellung } from "../stammdaten/index.ts";
import { withdrawalForYear } from "./asset-entnahme.ts";
import { kleinunternehmerInYear } from "./asset-kleinunternehmer.ts";
import { bookedPrivateUse, canBookYear, listAssets, privateUseAsBooked, privateUseForYear } from "./assets.ts";
import { withAdditions } from "./asset-nachtrag.ts";
import { afaPlanFehlerFeld, afaPlanFehlerListe, planDerAnlage, scheduleOf, zaehltImJahr } from "./asset-plan.ts";
import { afaSperren } from "./asset-sperre.ts";
import { iabHerabsetzungen } from "./iab.ts";
import { type AfaBuchenStand, afaPlanFehlerText, offeneAfaText } from "../../../lib/offene-afa.ts";
import { listLeasedVehicles, pendingLeasedVehicles, vehicleWithdrawalsForEuer } from "./leased-vehicles.ts";

/** Abschreibungen eines Jahres für die EÜR, aus dem Plan (gebucht oder nicht); mit `assetIds` nur die dieser Anlagen (EÜR je Betrieb, #484) */
export async function depreciationForEuer(year: number, q: Db | Tx = db, assetIds?: ReadonlySet<string>): Promise<EuerDepreciation> {
  const assets = (await withAdditions(q, await q.select().from(schema.assets))).filter((asset) => !assetIds || assetIds.has(asset.id));
  const company = await loadCompany(q);
  const tax = !nutztHandelsplan(company.rechtsform);
  const beginnMonat = company.wirtschaftsjahrBeginn;
  const minderungen = tax
    ? await iabHerabsetzungen(
        assets.map((asset) => asset.id),
        q,
      )
    : new Map<string, number>();
  const result: EuerDepreciation = {
    afa: 0,
    gwg: 0,
    sammelposten: 0,
    restbuchwert: 0,
  };
  for (const asset of assets) {
    const row = scheduleOf(asset, year, { beginnMonat, tax, herabsetzung: minderungen.get(asset.id) }).find((r) => r.year === year);
    if (!row) continue;
    if (asset.method === "gwg") result.gwg += row.depreciation;
    else if (asset.method === "sammelposten") result.sammelposten += row.depreciation;
    else result.afa += row.depreciation;
    if (row.specialDepreciation) result.sonderAfa = (result.sonderAfa ?? 0) + row.specialDepreciation;
    result.restbuchwert += row.disposal;
  }
  return result;
}

/**
 * Privatnutzung (beim Fahrrad nur Umsatzsteuer) und entnommene Anlagen eines Jahres für die EÜR, je mit der Umsatzsteuer
 * darauf; die Privatnutzung schon gebuchter Anlagen wie gebucht, damit EÜR und Abgleich zum Journal passen.
 * Mit `assetIds` nur die dieser Anlagen und ohne gemietete und geleaste Fahrzeuge (EÜR je Betrieb, #484: sie gehören zum Rückfall-Betrieb).
 */
export async function withdrawalsForEuer(year: number, q: Db | Tx = db, assetIds?: ReadonlySet<string>): Promise<EuerWithdrawals> {
  const assets = (await q.select().from(schema.assets)).filter((asset) => !assetIds || assetIds.has(asset.id));
  // Gemietete und geleaste Fahrzeuge (#3085) zählen wie ein Firmenwagen im Anlagenverzeichnis
  const fahrzeuge = assetIds ? { privateKfz: 0, ustEntnahmen: 0 } : await vehicleWithdrawalsForEuer(year, q);
  const result: EuerWithdrawals = { privateKfz: fahrzeuge.privateKfz, anlagenabgang: 0, ustEntnahmen: fahrzeuge.ustEntnahmen };
  const kleinunternehmer = await kleinunternehmerInYear(year, q);
  const gebucht = await bookedPrivateUse(year, q);
  for (const asset of assets) {
    const use = privateUseAsBooked(privateUseForYear(asset, year, kleinunternehmer), gebucht.get(asset.id));
    const withdrawal = withdrawalForYear(asset, year, kleinunternehmer);
    result.privateKfz += use?.withdrawal ?? 0;
    result.anlagenabgang += withdrawal?.value ?? 0;
    result.ustEntnahmen += (use?.vat ?? 0) + (withdrawal?.umsatz.vat ?? 0);
  }
  return result;
}

/** Privatnutzung für die Voranmeldung (Kz 81), je Fahrzeug oder Fahrrad; liest das Jahr einmal, danach je Monat */
export async function privateUseByMonth(year: number, q: Db | Tx = db) {
  const assets = await q.select().from(schema.assets);
  const kleinunternehmer = await kleinunternehmerInYear(year, q);
  const uses = assets.map((asset) => ({ asset, use: privateUseForYear(asset, year, kleinunternehmer) }));
  return (month: number) =>
    uses.flatMap(({ asset, use }) => {
      const index = use?.months.indexOf(month) ?? -1;
      const used = index >= 0 ? use!.byMonth[index]! : null;
      if (!used || used.vatBase === 0) return [];
      return [
        {
          assetId: asset.id,
          name: asset.name,
          base: used.vatBase,
          tax: used.vat,
        },
      ];
    });
}

/** Privatnutzung eines Monats (privateUseByMonth) */
export async function privateUseForMonth(year: number, month: number, q: Db | Tx = db) {
  return (await privateUseByMonth(year, q))(month);
}

/**
 * Jahre mit noch nicht gebuchter AfA, die sich schon buchen lassen (Vorjahr, im letzten Monat auch das laufende);
 * Jahre sind Wirtschaftsjahre (#2880)
 */
export async function pendingDepreciation(today: string): Promise<{ year: number; count: number; vehicles: number }[]> {
  const company = await loadCompany();
  const einstellung = wirtschaftsjahrEinstellung(company);
  const sperren = afaSperren(db, company);
  const current = wirtschaftsjahrZu(today, einstellung).jahr;
  const result: { year: number; count: number; vehicles: number }[] = [];
  for (const year of [current - 1, current]) {
    // In einem gesperrten Jahr wäre die Aufgabe nicht zu erledigen; die Liste der Anlagen zeigt sie weiter offen
    if (!canBookYear(year, today, einstellung.beginnMonat) || (await sperren.gesperrt(year))) continue;
    const { anlagen, fahrzeuge } = await offeneAfa(year);
    if (anlagen + fahrzeuge > 0) result.push({ year, count: anlagen, vehicles: fahrzeuge });
  }
  return result;
}

/**
 * Was „AfA … buchen“ im Jahr noch bucht: Anlagen und gemietete oder geleaste Fahrzeuge (#3085). `afaPlanFehler` nennt die
 * Anlagen, deren Plan sich nicht rechnen lässt; sie zählen nicht mit (#3922).
 */
export async function offeneAfa(year: number, q: Db | Tx = db): Promise<{ anlagen: number; fahrzeuge: number; afaPlanFehler?: string[] }> {
  const anlagen = await listAssets(year, q);
  return {
    anlagen: anlagen.filter((a) => a.pending).length,
    fahrzeuge: await pendingLeasedVehicles(year, q),
    ...afaPlanFehlerFeld(anlagen),
  };
}

type Anlagen = Awaited<ReturnType<typeof listAssets>>;
type Fahrzeuge = Awaited<ReturnType<typeof listLeasedVehicles>>;

/**
 * Was „AfA … buchen“ im Jahr bucht, für die Rückfrage auf Anlagen und Jahreserklärung (#2884). Buchbar, wenn etwas offen
 * ist und bookDepreciation durchginge: ab dem letzten Monat des Wirtschaftsjahres (#2880), das Jahr nicht gesperrt, jeder
 * Plan berechenbar und kein früheres Jahr zuerst zu buchen.
 * `listen`: die Anlagen und Fahrzeuge des Jahres, wenn der Aufrufer sie schon geladen hat (getAssets).
 */
export async function afaBuchenStand(
  year: number,
  today: string,
  q: Db | Tx = db,
  listen?: { anlagen: Anlagen; fahrzeuge: Fahrzeuge },
): Promise<AfaBuchenStand> {
  const anlagen = listen?.anlagen ?? (await listAssets(year, q));
  const fahrzeuge = listen?.fahrzeuge ?? (await listLeasedVehicles(year, q));
  const offen = anlagen.filter((a) => a.pending);
  const offeneFahrzeuge = fahrzeuge.filter((v) => v.pending).map((v) => v.name);
  const etwasOffen = offen.length + offeneFahrzeuge.length > 0;
  const company = await loadCompany(q);
  const { beginnMonat } = wirtschaftsjahrEinstellung(company);
  const sperren = afaSperren(q, company);
  const planFehlt = anlagen.some((a) => a.afaPlanFehler && !a.bookedYears.includes(year));
  return {
    jahr: year,
    anlagen: offen.length,
    summe: offen.reduce((s, a) => s + (a.year?.depreciation ?? 0) + (a.year?.specialDepreciation ?? 0), 0),
    restbuchwert: offen.reduce((s, a) => s + (a.year?.disposal ?? 0), 0),
    fahrzeuge: offeneFahrzeuge,
    buchbar:
      etwasOffen &&
      !planFehlt &&
      canBookYear(year, today, beginnMonat) &&
      !(await sperren.gesperrt(year)) &&
      !(await afaFrueherOffen(year, anlagen, fahrzeuge, company, q, sperren)).some((o) => o.pending && o.haeltAuf),
  };
}

/**
 * Offenes aus den Wirtschaftsjahren vor `year`, ab dem ersten Jahr einer Anlage bzw. eines Fahrzeugs: ungebuchte AfA oder
 * Privatnutzung (`pending`) und nicht berechenbare Pläne. `haeltAuf`: Es ist zuerst zu buchen, wie in der Meldung „Zuerst …
 * früherer Jahre buchen“ (todoOfYear, vehiclesTodo); sonst nimmt das Jahr nichts mehr an (afaSperren).
 */
async function afaFrueherOffen(year: number, anlagen: Anlagen, fahrzeuge: Fahrzeuge, company: Company, q: Db | Tx, sperren: ReturnType<typeof afaSperren>) {
  // Erstes Wirtschaftsjahr einer Anlage bzw. eines Fahrzeugs (#2880)
  const jahr = (datum: string) => wirtschaftsjahrNummer(datum, company.wirtschaftsjahrBeginn);
  const erstesJahr = Math.min(year, ...anlagen.map((a) => jahr(a.openingDate ?? a.acquisitionDate)), ...fahrzeuge.map((v) => jahr(v.leaseStart)));
  const offen: { jahr: number; name: string; fahrzeug: boolean; pending: boolean; afaPlanFehler: string | null; haeltAuf: boolean }[] = [];
  // Nacheinander: q kann eine Transaktion sein
  for (const y of Array.from({ length: year - erstesJahr }, (_, i) => erstesJahr + i)) {
    for (const v of (await listLeasedVehicles(y, q)).filter((x) => x.pending))
      offen.push({ jahr: y, name: v.name, fahrzeug: true, pending: true, afaPlanFehler: null, haeltAuf: true });
    for (const a of await listAssets(y, q)) {
      const fehler = a.bookedYears.includes(y) ? null : a.afaPlanFehler;
      if (!a.pending && !fehler) continue;
      offen.push({ jahr: y, name: a.name, fahrzeug: false, pending: a.pending, afaPlanFehler: fehler, haeltAuf: await sperren.haeltAuf(a, y) });
    }
  }
  return offen;
}

const jahreText = (jahre: readonly number[]) => [...new Set(jahre)].sort((a, b) => a - b).join(", ");

/**
 * Was vor dem Wechsel zur Bilanz im Jahr `year` noch zu buchen ist, aus allen früheren Jahren, die sich noch buchen lassen:
 * das Vorjahr mit Zahlen, ältere mit ihren Jahren, dazu die nicht berechenbaren Pläne. Sonst stünden die Anlagen zu hoch
 * in der Eröffnungsbilanz.
 */
export async function afaVorWechselOffen(year: number, q: Db | Tx = db): Promise<string[]> {
  const company = await loadCompany(q);
  const sperren = afaSperren(q, company);
  const alle = await afaFrueherOffen(year, await listAssets(year, q), await listLeasedVehicles(year, q), company, q, sperren);
  const offen: typeof alle = [];
  // haeltAuf gilt für Fahrzeuge immer; in einem gesperrten Jahr lässt sich aber auch ihre Privatnutzung nicht mehr buchen
  for (const o of alle) if (o.haeltAuf && !(o.fahrzeug && (await sperren.gesperrt(o.jahr)))) offen.push(o);
  const vorjahr = offen.filter((o) => o.jahr === year - 1 && o.pending);
  const zahlen = { anlagen: vorjahr.filter((o) => !o.fahrzeug).length, fahrzeuge: vorjahr.filter((o) => o.fahrzeug).length };
  const aelter = offen.filter((o) => o.jahr < year - 1 && o.pending);
  const fehler = afaPlanFehlerListe(offen);
  return [
    ...(vorjahr.length > 0 ? [`Für ${offeneAfaText(zahlen)} ist die AfA bzw. Privatnutzung des Vorjahres noch nicht gebucht.`] : []),
    ...(aelter.length > 0 ? [`Für ${jahreText(aelter.map((o) => o.jahr))} ist die AfA bzw. Privatnutzung noch nicht gebucht.`] : []),
    ...(fehler.length > 0 ? [afaPlanFehlerText(fehler)] : []),
  ];
}

/**
 * AfA bzw. Privatnutzung früherer Jahre, die nie gebucht wurde und sich nicht mehr buchen lässt, je Anlage mit ihren Jahren.
 * Das Anlagekonto kann dann höher stehen als das Verzeichnis, muss aber nicht: Eine Eröffnungsbilanz kann den richtigen
 * Buchwert schon tragen, und die Privatnutzung berührt es nicht. Jahre, die in der Eröffnung aus dem DATEV-Stapel stehen,
 * zählen nicht.
 */
export async function afaNichtMehrBuchbar(year: number, q: Db | Tx = db): Promise<string[]> {
  const company = await loadCompany(q);
  const sperren = afaSperren(q, company);
  const je = new Map<string, number[]>();
  for (const o of await afaFrueherOffen(year, await listAssets(year, q), [], company, q, sperren))
    if (o.pending && !o.haeltAuf && !(await sperren.imStapel(o.jahr))) je.set(o.name, [...(je.get(o.name) ?? []), o.jahr]);
  return [...je].map(([name, jahre]) => `${name} (${jahreText(jahre)})`);
}

/** Betroffene Anlagen mit Handelsplan, Steuerplan und der Abweichung im Wirtschaftsjahr. */
export async function iabAnlagenUeberleitungen(year: number, q: Db | Tx = db) {
  const assets = await withAdditions(q, await q.select().from(schema.assets));
  const beginnMonat = (await loadCompany(q)).wirtschaftsjahrBeginn;
  const minderungen = await iabHerabsetzungen(
    assets.map(({ id }) => id),
    q,
  );
  return assets.flatMap((asset) => {
    const minderung = minderungen.get(asset.id) ?? 0;
    if (!minderung && !asset.specialDepreciation.some(({ amount }) => amount > 0)) return [];
    const handelsplan = scheduleOf(asset, year, { beginnMonat });
    const { schedule: steuerplan, fehler } = planDerAnlage(asset, year, { beginnMonat, tax: true, herabsetzung: minderung });
    const handel = handelsplan.find((row) => row.year === year);
    const steuer = steuerplan.find((row) => row.year === year);
    if (!handel && !steuer) return [];
    const leer = { year, opening: 0, addition: 0, depreciation: 0, disposal: 0, closing: 0 };
    return [
      {
        asset,
        steuerplan,
        // Ohne ihn wären Abweichung und Steuerwerte falsch: E-Bilanz und Jahresabschluss melden den Grund
        name: asset.name,
        afaPlanFehler: zaehltImJahr(asset, year, beginnMonat) ? fehler : null,
        sonderAfa: steuer?.specialDepreciation ?? 0,
        steuerlicheAnschaffungskosten: costUntil({ ...asset, beginnMonat }, year) - minderung,
        differenz: iabAnlagenueberleitung(handel ?? leer, steuer ?? leer),
      },
    ];
  });
}

export async function iabAnlagenGewinn(year: number, q: Db | Tx = db): Promise<number> {
  return (await iabAnlagenUeberleitungen(year, q)).reduce((sum, { differenz }) => sum + differenz.gewinn, 0);
}
