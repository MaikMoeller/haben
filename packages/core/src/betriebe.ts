import { isEinzelunternehmen, type Rechtsform } from "./rechtsform.ts";

/*
 * Mehrere Betriebe eines Einzelunternehmers (#484): Ein Betrieb ist eine Eigenschaft der KOST1-Kostenstelle, deren Kennung
 * die Buchungszeile trägt. Mehrere gewerbliche Betriebe kann nur eine natürliche Person unterhalten, im Gegensatz zu Personen-
 * und Kapitalgesellschaften (BFH, Urteil vom 28.01.2026, X R 8/23, III.2.a, Rz. 19); Haben bietet sie deshalb nur
 * Einzelunternehmen und e.K. an. Einer der Betriebe ist der Fallback für Zeilen ohne KOST1. Die Zuordnung von Umsatzsteuer und
 * Vorsteuer zu den Betrieben (für die Anlage EÜR) und die Anlage EÜR je Betrieb folgen in späteren Stufen; Voranmeldung und
 * Erklärung bleiben gemeinsam (§ 2 Abs. 1 Satz 2 UStG).
 */

export const EINKUNFTSARTEN = { gewerbe: "Gewerbebetrieb", selbstaendig: "Selbständige Arbeit" } as const;
export type Einkunftsart = keyof typeof EINKUNFTSARTEN;
export const EINKUNFTSART_KEYS = Object.keys(EINKUNFTSARTEN) as [Einkunftsart, ...Einkunftsart[]];

/** Name des ersten Betriebs, wenn die Firmendaten keine Tätigkeit nennen */
export const HAUPTBETRIEB_NAME = "Hauptbetrieb";

/**
 * Hinweis beim Anlegen eines weiteren Betriebs. Ob zwei gewerbliche Tätigkeiten zwei Betriebe sind, hängt von ihrer
 * Gleichartigkeit und ihrem wirtschaftlichen, organisatorischen und finanziellen Zusammenhang ab; gemeinsame Kassen,
 * Aufzeichnungen oder Bankkonten sprechen nur für den finanziellen (BFH, Urteil vom 28.01.2026, X R 8/23, III.2.a, Rz. 18 bis 23).
 * Haben entscheidet das nicht.
 */
export const BETRIEBE_HINWEIS =
  "Ob zwei gewerbliche Tätigkeiten zwei Betriebe sind, hängt davon ab, wie gleichartig sie sind und wie eng sie wirtschaftlich, organisatorisch und finanziell zusammenhängen. Das klärst du mit der Steuerberatung.";

/** Betriebe gibt es nur im Einzelunternehmen und e.K., die sie in den Einstellungen einschalten */
export function betriebeAktiv(firma: { rechtsform: Rechtsform; mehrereBetriebe: boolean }): boolean {
  return firma.mehrereBetriebe && isEinzelunternehmen(firma.rechtsform);
}

/** Name des ersten Betriebs aus der Tätigkeit der Firmendaten, höchstens 80 Zeichen wie die Prüfung betriebe_name */
export function ersterBetriebName(taetigkeit: string): string {
  return [...taetigkeit.trim()].slice(0, 80).join("").trim() || HAUPTBETRIEB_NAME;
}

/** Gruppe im Bericht: ein Betrieb (seine id), KOST1 ohne Betrieb (Altbestand) oder Zeilen ohne KOST1 */
export type BetriebeGruppe = string;
export const GRUPPE_OHNE_BETRIEB = "ohneBetrieb";
export const GRUPPE_OHNE_KOST1 = "ohneKost1";

/** Gruppe einer KOST1-Kennung: Betrieb der Kostenstelle, Kennung ohne Betrieb oder keine Kennung */
export function betriebeGruppe(code: string | null, betriebJeKennung: ReadonlyMap<string, string>): BetriebeGruppe {
  if (code === null) return GRUPPE_OHNE_KOST1;
  return betriebJeKennung.get(code) ?? GRUPPE_OHNE_BETRIEB;
}
