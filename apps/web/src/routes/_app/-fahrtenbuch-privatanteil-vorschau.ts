import { formatEuro, formatKm, isZmJahr, periodLabel, type VatPeriod } from "@haben/core";
import type { ConfirmFact } from "../../components/ConfirmDialog.tsx";
import { formatDate } from "../../lib/format.ts";
import type { PrivateUseListEntry, PrivateUsePlan } from "../../server/modules/fahrtenbuch/index.ts";

/* Was die Rückfragen zum Buchen und Stornieren des Privatanteils nennen (#1092) */

/** „1. Quartal 2026“, das Jahr kurz als „Jahr 2026“ */
export const zeitraumName = (period: VatPeriod) => (isZmJahr(period) ? `Jahr ${period.year}` : periodLabel(period));

/** Im Satz: „Privatanteil für 1. Quartal 2026“, „Privatanteil für das Jahr 2026“ */
export const privatanteilFuer = (period: VatPeriod) => `Privatanteil für ${isZmJahr(period) ? "das " : ""}${zeitraumName(period)}`;

const privateKm = ({ total, business }: { total: number; business: number }) => `${formatKm(total - business)} von ${formatKm(total)}`;

const fakt = (label: string, betrag: number): ConfirmFact => ({ label, value: formatEuro(betrag) });

/** Zeitraum, Rechnung und Betrag, den die Buchung vom Privatkonto nimmt; beim Jahr dazu, was schon gebucht ist */
export function vorschauFakten(period: VatPeriod, { km, depreciation, acquisition, use, booked, posting }: PrivateUsePlan, partner?: string): ConfirmFact[] {
  return [
    { label: "Zeitraum", value: zeitraumName(period) },
    ...(partner ? [{ label: "Gesellschafter", value: partner }] : []),
    { label: "Private Kilometer", value: privateKm(km) },
    ...(depreciation > 0 ? [fakt("AfA im Zeitraum", depreciation)] : []),
    ...(acquisition > 0 ? [fakt("Kaufpreisanteil für die USt", acquisition)] : []),
    fakt("Entnahme", use.withdrawal),
    ...(use.vatBase > 0 ? [fakt("Bemessungsgrundlage", use.vatBase), fakt("Umsatzsteuer 19 %", use.vat)] : []),
    ...(booked ? [fakt("Schon gebucht", booked.withdrawal + booked.vat)] : []),
    { ...fakt("Wird gebucht", posting.withdrawal + posting.vat), strong: true },
  ];
}

function folge({ date, posting }: PrivateUsePlan): string {
  const tag = formatDate(date);
  const buchung =
    posting.withdrawal + posting.vat < 0
      ? `Bisher ist zu viel gebucht. Haben nimmt den Unterschied zum ${tag} aus den Privatentnahmen zurück.`
      : `Haben bucht den Betrag zum ${tag} als Privatentnahme.`;
  return posting.vatBase === 0 ? buchung : `${buchung} Die Umsatzsteuer steht danach in Kennzahl 81.`;
}

/** Folgen und was die Rechnung nicht enthält, je ein Absatz */
export function vorschauHinweise(plan: PrivateUsePlan, hasReference: boolean): string[] {
  const { km, reported, coverage } = plan;
  return [
    folge(plan),
    ...(reported ? ["Für diesen Zeitraum ist die Umsatzsteuer schon gemeldet. Gib danach eine berichtigte Meldung ab."] : []),
    ...(coverage.startsLate
      ? [`Das Fahrtenbuch beginnt erst am ${formatDate(coverage.startsLate)}. Hattest du das Fahrzeug schon davor, passt der Anteil nicht zu den Kosten.`]
      : []),
    ...(coverage.endsEarly
      ? [`Der letzte Eintrag ist vom ${formatDate(coverage.endsEarly)}. Bist du danach noch gefahren, trag vor dem Buchen den Kilometerstand ein.`]
      : []),
    ...(km.unrecorded > 0 ? [`${formatKm(km.unrecorded)} ohne Aufzeichnung zählen als privat.`] : []),
    ...(km.commute > 0
      ? [
          `${formatKm(km.commute)} Wege zur Betriebsstätte zählen als betrieblich. Den Teil ihrer Kosten, der über die Entfernungspauschale hinausgeht und nicht abziehbar ist, rechnet Haben nicht.`,
        ]
      : []),
    ...(hasReference
      ? []
      : [
          "Das Fahrzeug ist mit keiner Anlage verknüpft. Gehört es zum Anlagevermögen, fehlt hier die AfA, und Haben merkt nicht, wenn dort die 1-%-Regel gilt.",
        ]),
  ];
}

/** Dasselbe wie die Zeile der Liste (DESIGN.md, Rückfragen) */
export const stornoFakten = (p: PrivateUseListEntry): ConfirmFact[] => [
  { label: "Zeitraum", value: zeitraumName(p) },
  ...(p.partner ? [{ label: "Gesellschafter", value: p.partner }] : []),
  { label: "Private Kilometer", value: privateKm({ total: p.totalKm, business: p.businessKm }) },
  fakt("Entnahme", p.withdrawal),
  fakt("Umsatzsteuer", p.vat),
  { ...fakt("Gebucht", p.withdrawal + p.vat), strong: true },
];
