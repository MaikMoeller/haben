import { formatKm, isLateTrip, LATE_AFTER_DAYS, type TripKind, type TripSpan } from "@haben/core";
import { formatDate } from "../../lib/format.ts";
import { ERSTES_DATUM } from "../../lib/jahre.ts";
import { MAX_KM, MAX_TEXT } from "../../lib/fahrtenbuch.ts";
import { datumFehler } from "../../lib/use-submit-check.ts";
import type { TripInput } from "../../server/modules/fahrtenbuch/index.ts";

/* Formular „Fahrt eintragen“ (#1092): was darin steht, was fehlt und was an den Server geht */

/** Kilometerstände als Text der Felder; ein Kilometerstand ohne Fahrt nutzt nur startDate und startKm */
export interface FahrtEingabe {
  kind: TripKind;
  startDate: string;
  /** null: Das Ende folgt dem Beginn, bis jemand es ändert */
  endDate: string | null;
  startKm: string;
  endKm: string;
  destination: string;
  detour: string;
  purpose: string;
  partner: string;
}

export interface LetzterStand {
  km: number;
  date: string;
}

const kmText = (km: number) => km.toLocaleString("de-DE");

/** „10080“ und „10.080“; null bei allem, was kein ganzer Kilometerstand ist, auch „10080,5“ */
export function kmStand(text: string): number | null {
  const wert = text.trim();
  if (!/^(\d+|\d{1,3}(\.\d{3})+)$/.test(wert)) return null;
  const km = Number(wert.replaceAll(".", ""));
  return km <= MAX_KM ? km : null;
}

export const neueFahrt = (last: LetzterStand | null, heute: string): FahrtEingabe => ({
  kind: "betrieblich",
  startDate: heute,
  endDate: null,
  startKm: last ? kmText(last.km) : "",
  endKm: "",
  destination: "",
  detour: "",
  purpose: "",
  partner: "",
});

/** Eine Lücke als Privatfahrt vorgeschlagen, von Stand zu Stand */
export const fahrtAusLuecke = ({ startDate, endDate, startKm, endKm }: TripSpan, heute: string): FahrtEingabe => ({
  ...neueFahrt(null, heute),
  kind: "privat",
  startDate,
  endDate,
  startKm: kmText(startKm),
  endKm: kmText(endKm),
});

export const endeDerFahrt = ({ startDate, endDate }: Pick<FahrtEingabe, "startDate" | "endDate">) => endDate ?? startDate;

const kmFehler = (text: string) => (kmStand(text) === null ? "Trag den Kilometerstand in ganzen Kilometern ein, etwa 10.080." : null);

function endstandFehler({ startKm, endKm }: FahrtEingabe): string | null {
  const [start, ende] = [kmStand(startKm), kmStand(endKm)];
  if (ende === null) return kmFehler(endKm);
  return start !== null && ende <= start ? "Trag einen höheren Kilometerstand ein als zu Beginn." : null;
}

/** Fehler je Feld, dieselben Regeln wie am Server; ob die Kilometer zu den anderen Fahrten passen, weiß nur er */
export function fahrtFehler(e: FahrtEingabe, heute: string) {
  const fahrt = e.kind !== "stand";
  const betrieblich = e.kind === "betrieblich";
  return {
    startDate: datumFehler(e.startDate, ERSTES_DATUM, heute),
    endDate: fahrt ? datumFehler(endeDerFahrt(e), e.startDate <= heute && e.startDate ? e.startDate : ERSTES_DATUM, heute) : null,
    startKm: kmFehler(e.startKm),
    endKm: fahrt ? endstandFehler(e) : null,
    destination: betrieblich && e.destination.trim() === "" ? "Trag das Ziel ein." : null,
    purpose: betrieblich && e.purpose.trim() === "" ? "Trag den Zweck ein." : null,
    // Das Feld mit Vorschlägen begrenzt die Eingabe nicht wie die anderen
    partner: betrieblich && e.partner.trim().length > MAX_TEXT ? `Kürze die Angabe auf höchstens ${MAX_TEXT} Zeichen.` : null,
  };
}

/** Was an den Server geht, nach `fahrtFehler` ohne Fehler */
export function fahrtInput(vehicleId: string, e: FahrtEingabe): TripInput {
  const startKm = kmStand(e.startKm) ?? 0;
  if (e.kind === "stand") return { kind: "stand", vehicleId, date: e.startDate, km: startKm };
  const fahrt = { vehicleId, startDate: e.startDate, endDate: endeDerFahrt(e), startKm, endKm: kmStand(e.endKm) ?? 0 };
  if (e.kind === "privat") return { kind: "privat", ...fahrt };
  const destination = e.destination.trim();
  if (e.kind === "betriebsstaette") return { kind: "betriebsstaette", ...fahrt, destination };
  return { kind: "betrieblich", ...fahrt, destination, detour: e.detour.trim(), purpose: e.purpose.trim(), partner: e.partner.trim() };
}

/** Kilometer zwischen dem letzten Stand und dem Beginn der Eingabe; sie stehen danach als Lücke in der Liste */
export function lueckeVorher(last: LetzterStand | null, { startKm }: FahrtEingabe): number {
  const start = kmStand(startKm);
  return last && start !== null && start > last.km ? start - last.km : 0;
}

/** Was der Eintrag nach sich zieht: eine Lücke davor und der Hinweis „Spät erfasst“; beides hält ihn nicht auf */
export function folgenDerEingabe(last: LetzterStand | null, eingabe: FahrtEingabe, heute: string): string[] {
  const luecke = lueckeVorher(last, eingabe);
  const ende = eingabe.kind === "stand" ? eingabe.startDate : endeDerFahrt(eingabe);
  const spaet = ende !== "" && isLateTrip({ endDate: ende, recordedOn: heute });
  return [
    ...(last && luecke > 0
      ? [
          `Seit dem letzten Stand vom ${formatDate(last.date)} fehlen ${formatKm(luecke)}. Sie stehen danach als „Ohne Aufzeichnung“ in der Liste, dort kannst du sie als Privatfahrt eintragen.`,
        ]
      : []),
    ...(spaet
      ? [`Ein Fahrtenbuch muss zeitnah geführt sein. Nach mehr als ${LATE_AFTER_DAYS} Tagen bekommt der Eintrag den Hinweis „Spät erfasst“, auch im Export.`]
      : []),
  ];
}
