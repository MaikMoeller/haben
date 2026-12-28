import { formatEuro } from "@haben/core";
import type { getErinnerungen, getErinnerungenAnzahl, runErinnerungen } from "../server/functions/zahlungserinnerung.ts";
import { abschlussText, FREIGEBEN_JE_AUFRUF } from "./freigabe.ts";
import { arbeiteInPaketen, type Steuerung } from "./freigabe-ablauf.ts";

/* Vorbereitete Zahlungserinnerungen freigeben (#4064), ohne React */

export type ErinnerungsDaten = Awaited<ReturnType<typeof getErinnerungen>>;
export type Erinnerung = ErinnerungsDaten["bereit"][number];
type Ergebnis = Awaited<ReturnType<typeof runErinnerungen>>[number];
export type FreigabeAufruf = (auswahl: Pick<Erinnerung, "id" | "open" | "empfaenger">[]) => Promise<Ergebnis[]>;

/** „Eine Zahlungserinnerung“, „3 Zahlungserinnerungen“ */
export const erinnerungenText = (n: number) => (n === 1 ? "Eine Zahlungserinnerung" : `${n} Zahlungserinnerungen`);

/** Was die Rückfrage vor dem Senden nennt (DESIGN.md › Folgenreiche Aktionen); ohne `frist` geht dieselbe Erinnerung noch einmal hinaus */
export function bestaetigung(auswahl: readonly Erinnerung[], frist?: number): { label: string; value: string; strong?: boolean }[] {
  const [eine] = auswahl;
  const einzeln =
    auswahl.length === 1 && eine
      ? [
          { label: "Rechnung", value: eine.number },
          { label: "Kunde", value: eine.customer },
          { label: "Empfänger", value: eine.empfaenger },
        ]
      : [];
  return [
    ...einzeln,
    ...(frist === undefined ? [] : [{ label: "Zahlungsfrist", value: `${frist} ${frist === 1 ? "Tag" : "Tage"}` }]),
    { label: "Offener Betrag", value: formatEuro(auswahl.reduce((summe, e) => summe + e.open, 0)), strong: true },
  ];
}

/** Hinweis im Mahnwesen; null, wenn nichts ansteht. Angehaltene gehören dazu: Sonst merkt niemand, dass etwas fehlt */
export function wartendText({ bereit, nichtGesendet, angehalten }: Awaited<ReturnType<typeof getErinnerungenAnzahl>>): string | null {
  const teile = [
    bereit > 0 && `${bereit} ${bereit === 1 ? "wartet" : "warten"} auf deine Freigabe`,
    nichtGesendet > 0 && `${nichtGesendet} nicht gesendet`,
    angehalten > 0 && `${angehalten} angehalten`,
  ].filter(Boolean);
  return teile.length > 0 ? `Zahlungserinnerungen: ${teile.join(", ")}.` : null;
}

/** Warum die Erinnerung nicht hinausging; null, wenn sie gesendet ist */
const grund = (e: Ergebnis) => e.fehler ?? (e.versand?.status === "fehlgeschlagen" ? e.versand.fehler : null);

/** Gibt die Auswahl in Paketen frei; `nichtFreigegeben` nennt zu allem, was nicht hinausging, den Grund */
export async function erinnerungenFreigeben(auswahl: readonly Erinnerung[], aufruf: FreigabeAufruf, steuerung: Steuerung) {
  const namen = new Map(auswahl.map((e) => [e.id, e]));
  const { fertig, ...ende } = await arbeiteInPaketen(
    auswahl.map(({ id, open, empfaenger }) => ({ id, open, empfaenger })),
    aufruf,
    FREIGEBEN_JE_AUFRUF,
    steuerung,
  );
  const gesendet = fertig.filter((e) => grund(e) === null).length;
  const offen = fertig.length - gesendet;
  const text = [`${gesendet === 0 ? "Keine Zahlungserinnerung" : erinnerungenText(gesendet)} gesendet.`, offen > 0 && `${offen} nicht gesendet.`];
  return {
    nichtFreigegeben: fertig.flatMap((e) => {
      const erinnerung = namen.get(e.id);
      const warum = grund(e);
      return warum && erinnerung ? [{ id: e.id, kunde: erinnerung.customer, zeile: erinnerung.number, grund: warum }] : [];
    }),
    meldung: abschlussText(text.filter(Boolean).join(" "), ende),
    gelungen: !ende.fehler && offen === 0,
  };
}
