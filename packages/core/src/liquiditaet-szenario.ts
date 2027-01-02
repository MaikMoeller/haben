import { addDays, naechsterWerktag } from "./holidays.ts";
import type { LiquiditaetsPosten } from "./liquiditaet.ts";
import { formatEuro, type Cents } from "./money.ts";
import { datumDeutsch } from "./period.ts";
import type { Bundesland } from "./steuernummer.ts";

/*
 * Szenario der Liquiditätsvorschau (#2539): „Kunde zahlt N Tage später“. Es verschiebt nur die Posten vor dem Rechnen des
 * Verlaufs, gespeichert wird nichts. Die Tage kommen auf den Termin der Vorschau obendrauf, also auch auf den erwarteten
 * Zahltag aus dem Zahlungsverhalten (#2759).
 */

/** Höchstens ein Jahr: Weiter reicht kein Horizont */
export const SZENARIO_TAGE_MAX = 365;
/** Vorschläge der Seite */
export const SZENARIO_TAGE = [14, 30, 60] as const;
export const SZENARIO_TAGE_STANDARD = 30;

export interface Szenario {
  /** ID des Kontakts oder alle Kunden */
  kunde: string;
  tage: number;
}
export const ALLE_KUNDEN = "alle";

/** Tag, an dem die Umsatzsteuer eines verschobenen Postens entsteht */
function steuerTag(steuer: NonNullable<LiquiditaetsPosten["steuer"]>, zahltag: string): string {
  if (!steuer.mitZahlung) return steuer.datum;
  return steuer.spaetestens && steuer.spaetestens < zahltag ? steuer.spaetestens : zahltag;
}

/** Die Posten mit den späteren Zahlungen des Kunden; alle übrigen bleiben, wie sie sind */
export function verschiebePosten(posten: readonly LiquiditaetsPosten[], { kunde, tage }: Szenario, bundesland: Bundesland | null): LiquiditaetsPosten[] {
  return posten.map((p) => {
    if (!p.kunde || (kunde !== ALLE_KUNDEN && p.kunde.id !== kunde)) return p;
    const datum = naechsterWerktag(addDays(p.datum, tage), bundesland);
    return { ...p, datum, sicherheit: "geschaetzt", ...(p.steuer ? { steuer: { ...p.steuer, datum: steuerTag(p.steuer, datum) } } : {}) };
  });
}

/** Kunden mit verschiebbaren Posten, für die Auswahl, nach Namen */
export function szenarioKunden(posten: readonly LiquiditaetsPosten[]): { id: string; name: string }[] {
  return [...new Map(posten.flatMap((p) => (p.kunde ? [[p.kunde.id, p.kunde] as const] : []))).values()].sort((a, b) => a.name.localeCompare(b.name, "de"));
}

/** Eingänge, die das Szenario über das Ende des Horizonts hinaus verschiebt: Sie fehlen im Stand am Ende */
export interface NachDemEnde {
  anzahl: number;
  betrag: Cents;
}

/** `verschoben` sind dieselben Posten in derselben Reihenfolge, wie `verschiebePosten` sie liefert */
export function nachDemEnde(posten: readonly LiquiditaetsPosten[], verschoben: readonly LiquiditaetsPosten[], bis: string): NachDemEnde {
  const hinaus = posten.filter((p, i) => p.datum <= bis && verschoben[i]!.datum > bis);
  return { anzahl: hinaus.length, betrag: hinaus.reduce((summe, p) => summe + p.betrag, 0) };
}

/** Name in Auswahl und Satz; ein Link kann einen Kunden nennen, der in dieser Ansicht keine Eingänge hat */
export function szenarioKundeName(kunden: readonly { id: string; name: string }[], id: string): string {
  if (id === ALLE_KUNDEN) return "Alle Kunden";
  return kunden.find((k) => k.id === id)?.name ?? "Kunde ohne Eingänge";
}

/**
 * Der Satz über der Kurve, was das Szenario rechnet, ohne das Wort „Szenario“ vorn: Die Seite stellt es davor, der Kopf
 * des Exports nennt den Satz als Wert. Eingänge, die über das Ende hinaus rutschen, erklärt der zweite Satz.
 */
export function szenarioHinweisText({
  kunde,
  ohne,
  bis,
  nachDemEnde,
}: {
  kunde?: { name: string; tage: number } | undefined;
  ohne?: string | undefined;
  bis: string;
  nachDemEnde: NachDemEnde;
}): string {
  const kern = [kunde && `${kunde.name}, Zahlung ${kunde.tage} ${kunde.tage === 1 ? "Tag" : "Tage"} später`, ohne].filter(Boolean).join("; ");
  const { anzahl, betrag } = nachDemEnde;
  const hinaus =
    anzahl > 0
      ? ` ${anzahl === 1 ? "Ein Eingang" : `${anzahl} Eingänge`} über ${formatEuro(betrag)} ${anzahl === 1 ? "kommt" : "kommen"} dadurch erst nach dem ${datumDeutsch(bis)} und ${anzahl === 1 ? "fehlt" : "fehlen"} im Stand am Ende.`
      : "";
  return `${kern}.${hinaus}`;
}
