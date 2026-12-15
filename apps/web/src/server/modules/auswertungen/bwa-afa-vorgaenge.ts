import { AFA_VERTEILUNG_TEXT, FAHRZEUG_OHNE_BUCHUNG, type Zeitraum } from "@haben/core";
import type { BwaVorgang } from "./bwa.ts";

/*
 * Die AfA aus dem Anlagenverzeichnis im Drilldown der BWA (#1635): Ohne eigene Buchung trägt ein Betrag den Namen der Anlage
 * und wie er verteilt ist. Über mehr als einen Monat stehen die Monatsanteile einer Anlage in einer Zeile mit ihrer Summe und
 * der Zahl der Monate, damit das Jahr nicht je Anlage zwölf Zeilen hat; im Einzelmonat bleibt es eine Zeile je Anteil.
 * Abweichung der Jahres-AfA, Restbuchwert, Entnahme, Sonder-AfA und gebuchte Beträge bleiben eigene Zeilen mit ihrem Tag.
 */

type Anlage = NonNullable<BwaVorgang["anlage"]>;

/**
 * Eine Anlage im Drilldown: ihr Name, ohne Buchung dazu, wie die AfA verteilt ist oder dass der Betrag laut Plan ist; bei
 * einem gemieteten oder geleasten Fahrzeug, dass die Privatnutzung noch nicht gebucht ist (#3085)
 */
export function anlagenText(anlage: Anlage): string {
  if (!anlage.ausPlan) return anlage.name;
  if (anlage.fahrzeug) return `${anlage.name} · ${FAHRZEUG_OHNE_BUCHUNG}`;
  return `${anlage.name} · ${anlage.verteilung ? AFA_VERTEILUNG_TEXT[anlage.verteilung] : "laut Anlagenverzeichnis"}`;
}

/** Ein Monatsanteil oder die volle AfA im Anschaffungsmonat, ohne eigene Buchung: Diese fasst der Drilldown zusammen */
const zusammenfassbar = (v: BwaVorgang): v is BwaVorgang & { anlage: Anlage } =>
  !!v.anlage?.ausPlan && (v.anlage.verteilung === "anteilig" || v.anlage.verteilung === "voll");

/** Die Anteile einer Anlage in einer Zeile: Datum des ersten, Summe, „11 Monate anteilig“ (Zahl und Monate ungetrennt) und, bei mehr als einem, die Monate */
function zusammen(teile: readonly (BwaVorgang & { anlage: Anlage })[]): BwaVorgang {
  const [erster] = teile;
  const letzter = teile.at(-1)!;
  const { anlage } = erster!;
  const text =
    anlage.verteilung === "anteilig" ? `${anlage.name} · ${teile.length === 1 ? "1\u00a0Monat" : `${teile.length}\u00a0Monate`} anteilig` : anlagenText(anlage);
  return {
    ...erster!,
    betrag: teile.reduce((s, v) => s + v.betrag, 0),
    text,
    ...(teile.length > 1 ? { monate: { von: `${erster!.datum.slice(0, 8)}01`, bis: letzter.datum } } : {}),
  };
}

/** Über mehr als einen Monat je Anlage und Verteilung eine Zeile statt einer je Monat; Vorgänge nach Datum sortiert */
export function afaJeAnlage(vorgaenge: readonly BwaVorgang[], zeitraum: Zeitraum): BwaVorgang[] {
  if (zeitraum.von.slice(0, 7) === zeitraum.bis.slice(0, 7)) return [...vorgaenge];
  const gruppen = new Map<string, (BwaVorgang & { anlage: Anlage })[]>();
  const einzeln: BwaVorgang[] = [];
  for (const v of [...vorgaenge].sort((a, b) => a.datum.localeCompare(b.datum))) {
    if (!zusammenfassbar(v)) {
      einzeln.push(v);
      continue;
    }
    const key = `${v.anlage.id}|${v.anlage.verteilung}`;
    gruppen.set(key, [...(gruppen.get(key) ?? []), v]);
  }
  return [...einzeln, ...[...gruppen.values()].map(zusammen)];
}
