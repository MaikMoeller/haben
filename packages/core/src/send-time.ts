import type { Bundesland } from "./steuernummer.ts";
import { addDays, naechsterWerktag } from "./holidays.ts";
import { datumDeutsch, germanDay } from "./period.ts";

/**
 * Termin eines geplanten Versands (#4062): Tag und volle Stunde in Berliner Zeit. Gespeichert wird der Zeitpunkt, damit der
 * Server unabhängig von seiner Zeitzone weiß, wann er fällig ist.
 */

/** Zu dieser Stunde schlägt Haben den Versand vor */
export const SUGGESTED_SEND_HOUR = 8;

const berlinHourFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Berlin" });

/** Tag und Stunde in Berlin zu einem Zeitpunkt */
export function berlinDateHour(instant: Date): { date: string; hour: number } {
  return { date: germanDay(instant), hour: Number(berlinHourFormat.format(instant)) };
}

/**
 * Der Zeitpunkt zu Tag und voller Stunde in Berlin; null, wenn es ihn nicht gibt: ein falsches Datum oder die Stunde, die im
 * März ausfällt. Sommerzeit zuerst, deshalb zählt die doppelte Stunde im Oktober beim ersten Mal.
 */
export function berlinInstant(date: string, hour: number): Date | null {
  const utc = new Date(`${date}T00:00:00Z`).getTime();
  if (Number.isNaN(utc) || !Number.isInteger(hour)) return null;
  const kandidaten = [2, 1].map((offset) => new Date(utc + (hour - offset) * 3_600_000));
  return (
    kandidaten.find((instant) => {
      const berlin = berlinDateHour(instant);
      return berlin.date === date && berlin.hour === hour;
    }) ?? null
  );
}

/** Der nächste Werktag um 8 Uhr; vor 8 Uhr an einem Werktag ist das derselbe Tag */
export function suggestedSendTime(now: Date, bundesland: Bundesland | null): { date: string; hour: number } {
  const { date, hour } = berlinDateHour(now);
  return { date: naechsterWerktag(hour < SUGGESTED_SEND_HOUR ? date : addDays(date, 1), bundesland), hour: SUGGESTED_SEND_HOUR };
}

/** Warum sich zu diesem Termin nichts planen lässt; null, wenn er passt */
export function sendTimeProblem(date: string, hour: number, now: Date): string | null {
  const instant = berlinInstant(date, hour);
  if (!instant) {
    // Mittag gibt es an jedem Tag: Fehlt auch er, stimmt das Datum nicht
    return berlinInstant(date, 12) ? `Am ${datumDeutsch(date)} gibt es ${hour} Uhr nicht (Zeitumstellung).` : "Das Datum gibt es nicht.";
  }
  if (instant <= now) return "Wähl einen Termin in der Zukunft.";
  const heute = germanDay(now);
  if (date > `${Number(heute.slice(0, 4)) + 1}${heute.slice(4)}`) return "Planen lässt sich höchstens ein Jahr im Voraus.";
  return null;
}

/** „12.05., 8 Uhr“; mit Jahr, wenn es nicht das laufende ist */
export function sendTimeLabel(instant: Date, now: Date): string {
  const { date, hour } = berlinDateHour(instant);
  const tag = datumDeutsch(date);
  return `${date.slice(0, 4) === germanDay(now).slice(0, 4) ? tag.slice(0, 6) : tag}, ${hour} Uhr`;
}
