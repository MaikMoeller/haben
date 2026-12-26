import { type Cents, formatEuro, germanDay, offeneZahllast, periodLabel, periodRange, periodsLabel, vatPostenFaelligkeit, type VatPeriod } from "@haben/core";
import { daysUntil, formatLongDate, relativeDays } from "../lib/format.ts";
import type { Todo } from "./UebersichtAufgaben.tsx";
import type { UebersichtDaten } from "./UebersichtKennzahlen.tsx";

/** Stand der Voranmeldung des Zeitraums und des Steuerkontos für die Übersicht */
export function voranmeldungStand(data: UebersichtDaten) {
  const vatRequired = !data.kleinunternehmer && !data.exempt;
  // Abgegebene Voranmeldungen: was je Posten noch offen ist; Zeiträume ohne Abgabe nach den Buchungen, abzüglich
  // schon eingezogener Lastschriften ohne Bezug (dann ist der Kontostand bereits um sie gesunken). Vor der ersten
  // Voranmeldung aus Haben ist nichts fällig (wie bei den Fristen); ein gespeicherter Entwurf zeigt, dass es dennoch bearbeitet wird
  const {
    abgegeben: sent,
    vorStart,
    offen: zahllastOffen,
    zeitraumOffen,
    fruehereOffen,
  } = offeneZahllast({
    posten: data.vatOpen,
    zeitraum: data.period,
    status: data.current?.status ?? null,
    voranmeldungenAb: data.voranmeldungenAb,
    berechnet: data.computedKz83,
    angemeldet: data.vatAngemeldet,
    gezahlt: data.vatPaid,
    fruehere: data.vatFruehere,
  });
  // Der Mehrbetrag einer Berichtigung wird frühestens mit ihrer Abgabe fällig (`vatPostenFaelligkeit`)
  const faellig = data.current?.berichtigt ? vatPostenFaelligkeit(data.dueDate, germanDay()) : data.dueDate;
  const unbezahlt = data.vatOpen.filter((p) => p.offen > 0);
  /** Zeiträume ohne Abgabe, von denen etwas offen ist */
  const ohneAbgabeOffen = [...fruehereOffen, ...(zeitraumOffen > 0 ? [{ ...data.period, faellig }] : [])];
  // Steuerkonto: reicht der Stand für die Zahllast, die das Finanzamt per Lastschrift einzieht?
  const zahllast = data.current?.status === "sent" ? data.current.kz83 : vorStart ? 0 : data.computedKz83;
  const taxAccount = data.invoices.bank.find((a) => a.purpose === "steuer");
  const periodOpen = data.vatOpen.filter((p) => p.year === data.period.year && p.month === data.period.month).reduce((sum, p) => sum + p.offen, 0);
  // Bestehende Anmeldungen und ihre offenen Beträge bleiben auch ohne reguläre Abgabepflicht erreichbar.
  const showVatPeriod = data.current !== null || periodOpen !== 0 || (!vorStart && (vatRequired || data.computedKz83 !== 0));
  const taxShortfall = taxAccount && taxAccount.balance !== null && zahllastOffen > 0 ? zahllastOffen - taxAccount.balance : 0;
  // Nach der Frist sagen Aufgabe und Kennzahl „überfällig“ wie die Seite der Voranmeldung, nicht nur über die Farbe. Eine
  // offene Berichtigung nicht: Der Zeitraum ist schon fristgerecht abgegeben (wie bei den Fristen, abgegebeneZeitraeume)
  const ueberfaellig = !sent && vatRequired && !vorStart && !data.current?.berichtigt && daysUntil(data.dueDate) < 0;
  return {
    sent,
    vatRequired,
    vorStart,
    ueberfaellig,
    zahllast,
    periodOpen,
    showVatPeriod,
    zahllastOffen,
    unbezahlt,
    ohneAbgabeOffen,
    /** Nach einem Wechsel zum Kleinunternehmer kann aus der Zeit davor noch etwas offen sein */
    steuerkontoNoetig: vatRequired || unbezahlt.length > 0 || fruehereOffen.length > 0,
    taxAccount,
    taxShortfall,
  };
}
export type VoranmeldungStand = ReturnType<typeof voranmeldungStand>;

const fruehesteFaelligkeit = (zeitraeume: readonly { faellig: string }[]) => zeitraeume.map((z) => z.faellig).sort()[0];

/** Wofür auf dem Steuerkonto Geld fehlt: die Zeiträume der Reihe nach, jeder einmal, und die früheste Fälligkeit */
function fehlbetragSatz(betrag: Cents, offen: readonly (VatPeriod & { faellig: string })[]): string {
  // Eine Berichtigung hat denselben Zeitraum wie die berichtigte Voranmeldung
  const zeitraeume = [...new Map(offen.map((p) => [periodRange(p).start, p]))].sort(([a], [b]) => a.localeCompare(b)).map(([, p]) => p);
  const faellig = fruehesteFaelligkeit(offen)!;
  const vorbei = daysUntil(faellig) < 0;
  const teil = zeitraeume.length === 1 ? "" : vorbei ? "teils " : "zuerst ";
  return `Es fehlen ${formatEuro(betrag)} für ${periodsLabel(zeitraeume)}, ${teil}fällig ${vorbei ? "seit " : ""}${formatLongDate(faellig)}`;
}

/** Umsatzsteuer: die Voranmeldung des Zeitraums, unbezahlte Voranmeldungen und ein zu knappes Steuerkonto */
export function umsatzsteuerAufgaben(
  data: UebersichtDaten,
  { sent, vatRequired, vorStart, ueberfaellig, unbezahlt, ohneAbgabeOffen, steuerkontoNoetig, taxAccount, taxShortfall }: VoranmeldungStand,
): Todo[] {
  const todos: Todo[] = [];
  if (!sent && vatRequired && !vorStart) {
    todos.push({
      title: `Voranmeldung ${periodLabel(data.period)} senden`,
      detail: ueberfaellig ? `Überfällig ${relativeDays(daysUntil(data.dueDate))} (${formatLongDate(data.dueDate)})` : `Fällig ${formatLongDate(data.dueDate)}`,
      frist: data.dueDate,
      action: "Öffnen",
      tone: daysUntil(data.dueDate) <= 3 ? "warn" : "info",
      to: "/umsatzsteuer/$zeitraum",
    });
  }
  const ueberfaelligerPosten = (p: { faellig: string }) => daysUntil(p.faellig) < 0;
  for (const posten of unbezahlt.filter(ueberfaelligerPosten)) {
    todos.push({
      id: `ustva-${posten.vatReturnId}`,
      title: `Umsatzsteuer ${periodLabel(posten)}${posten.berichtigt ? " (Berichtigung)" : ""} nicht bezahlt`,
      detail: `${formatEuro(posten.offen)} offen, fällig seit ${formatLongDate(posten.faellig)}; Lastschrift im Bankabgleich der Voranmeldung zuordnen`,
      frist: posten.faellig,
      action: "Zur Bank",
      tone: "warn",
      to: "/bank",
    });
  }
  if (taxAccount && taxShortfall > 0 && steuerkontoNoetig) {
    todos.push({
      title: `Steuerkonto ${taxAccount.name} deckt die Zahllast nicht`,
      // Vor dem Start enthält der Fehlbetrag nur offene Voranmeldungen früherer Zeiträume, nicht den der Seite
      detail: vorStart ? `Es fehlen ${formatEuro(taxShortfall)} für offene Voranmeldungen` : fehlbetragSatz(taxShortfall, [...unbezahlt, ...ohneAbgabeOffen]),
      // Platzt die Lastschrift, gilt die Steuer nicht als am Fälligkeitstag entrichtet (§ 224 Abs. 2 Nr. 3 AO): Säumniszuschläge (§ 240 AO).
      // Überfällige abgegebene Voranmeldungen haben oben ihre eigene Aufgabe
      frist: vorStart ? undefined : fruehesteFaelligkeit([...unbezahlt.filter((p) => !ueberfaelligerPosten(p)), ...ohneAbgabeOffen]),
      action: "Zur Bank",
      tone: "warn",
      to: "/bank",
    });
  }
  return todos;
}
