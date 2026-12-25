import { germanDay, monthIndex, monthOfDate, monthOfIndex, monthsBack, parsePeriodKey, periodKey, periodLabel, type VatPeriod } from "@haben/core";

/* Monat der Vorprüfung in der Adresse (#4061), JJJJ-MM */

const verschoben = (monat: VatPeriod, schritt: number): VatPeriod => monthOfIndex(monthIndex(monat) + schritt);

/** Der Monat aus der Adresse; ohne gültigen Monat der letzte abgelaufene */
export function vorpruefungMonat(monat: string | undefined, heute = germanDay(new Date())): VatPeriod {
  const gewaehlt = monat ? parsePeriodKey(monat) : null;
  return gewaehlt && gewaehlt.month <= 12 ? gewaehlt : verschoben(monthOfDate(heute), -1);
}

/** Zur Auswahl: der laufende und die zwölf Monate davor, dazu der gezeigte; Pfeile bis zum laufenden Monat */
export function monatswahl(gezeigt: VatPeriod, heute = germanDay(new Date())) {
  const laufend = monthOfDate(heute);
  const monate = monthsBack(laufend, 13);
  if (!monate.some((m) => periodKey(m) === periodKey(gezeigt))) monate.push(gezeigt);
  const schritt = (name: string, n: number) => {
    const ziel = verschoben(gezeigt, n);
    return { label: `${name} ${periodLabel(ziel)}`, monat: periodKey(ziel) };
  };
  return {
    optionen: monate.map((m) => ({ value: periodKey(m), label: periodLabel(m) })),
    zurueck: gezeigt.year > 2000 ? schritt("Vormonat", -1) : null,
    vor: periodKey(gezeigt) < periodKey(laufend) ? schritt("Folgemonat", 1) : null,
  };
}
