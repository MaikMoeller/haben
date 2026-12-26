import { addDays, periodRange, type VatPeriod } from "@haben/core";
import type { PreflightIssue } from "../server/modules/umsatzsteuer/index.ts";

/* Hinweise der Vorprüfung (#4061): wohin sie führen, für Voranmeldung, Monatsansicht und KI-Werkzeuge gleich */

export type VorpruefungZiel =
  | { to: "/bank"; search: { konto: string; bewegung?: "zugang" | "abgang"; von?: string; bis?: string } }
  | { to: "/belege"; search: { status: "gebucht" } | { status: "unvollstaendig"; von: string; bis: string } }
  | { to: "/rechnungen"; search: { status: "entwurf"; von: string; bis: string } }
  | { to: "/konten/$konto"; params: { konto: string }; search: { von: string; bis: string } }
  | { to: "/rechnungen/wiederkehrend" | "/dauerbelege" | "/konten" | "/buchungen"; search?: undefined };

export const VORPRUEFUNG_ZIEL_NAME: Record<PreflightIssue["link"], string> = {
  "/bank": "Zur Bank",
  "/belege": "Zu den Belegen",
  "/rechnungen": "Zu den Rechnungen",
  "/rechnungen/wiederkehrend": "Zu den Vorlagen",
  "/dauerbelege": "Zu den Dauerbelegen",
  "/konten": "Zu den Konten",
  "/buchungen": "Zu den Buchungen",
};

/** Die Liste zum Hinweis, wo es geht nur mit den Einträgen, die er zählt */
export function vorpruefungZiel(issue: PreflightIssue, period: VatPeriod): VorpruefungZiel {
  const { start, end } = periodRange(period);
  const zeitraum = { von: start, bis: addDays(end, -1) };
  switch (issue.link) {
    case "/bank":
      // Ein Konto, dessen Umsätze zu früh aufhören, führt zu ihm; offene Umsätze zählen über alle Konten
      return { to: "/bank", search: { konto: issue.konto ?? "alle", ...(issue.bewegung ? { bewegung: issue.bewegung, ...zeitraum } : {}) } };
    case "/belege":
      return { to: "/belege", search: issue.belegFilter ? { status: issue.belegFilter } : { status: "unvollstaendig", ...zeitraum } };
    case "/rechnungen":
      return { to: "/rechnungen", search: { status: "entwurf", ...zeitraum } };
    case "/konten":
      return issue.sachkonto ? { to: "/konten/$konto", params: { konto: issue.sachkonto }, search: zeitraum } : { to: "/konten" };
    default:
      return { to: issue.link };
  }
}

/** Dasselbe Ziel als Pfad mit Suche, für Links außerhalb der Oberfläche */
export function vorpruefungAdresse(issue: PreflightIssue, period: VatPeriod): string {
  const ziel = vorpruefungZiel(issue, period);
  const pfad = ziel.to === "/konten/$konto" ? `/konten/${ziel.params.konto}` : ziel.to;
  return ziel.search ? `${pfad}?${new URLSearchParams(ziel.search)}` : pfad;
}
