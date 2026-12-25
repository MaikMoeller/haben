/*
 * Kostenstellen eines Markenprofils (#245) als Vorgabe für die Positionen einer Rechnung, damit die Auswertung nach
 * Kostenstellen den Umsatz je Marke zeigt. Editor und Server (rechnungen/marken-kostenstellen.ts) entscheiden damit gleich.
 */

/** KOST1 und KOST2 für neue Positionen, unabhängig voneinander; null = keine */
export interface Kostenvorgabe {
  defaultKost1Id: string | null;
  defaultKost2Id: string | null;
}

/** Vorgabe eines Profils und die Wahl dahinter: Eine archivierte bleibt gewählt, wird aber nicht mehr vorgegeben */
export interface ProfilKostenstellen extends Kostenvorgabe {
  gewaehlteKost1Id: string | null;
  gewaehlteKost2Id: string | null;
}

/** Was außer dem Profil entscheidet: Eine Anzahlung trägt keine Kostenstellen, erst die Schlussrechnung */
interface Rechnungsart {
  variant?: "abschlag" | "schluss" | null | undefined;
  advanceType?: "anzahlung" | "teilleistung" | null | undefined;
}

export const OHNE_KOSTENSTELLEN: ProfilKostenstellen = { defaultKost1Id: null, defaultKost2Id: null, gewaehlteKost1Id: null, gewaehlteKost2Id: null };

const FELDER = [
  { vorgabe: "defaultKost1Id", wahl: "gewaehlteKost1Id", position: "kost1Id" },
  { vorgabe: "defaultKost2Id", wahl: "gewaehlteKost2Id", position: "kost2Id" },
] as const;

/** Anforderung vor der Leistung; ohne Angabe ist ein Abschlag eine (draftValues) */
export const istAnzahlung = ({ variant, advanceType }: Rechnungsart): boolean => variant === "abschlag" && advanceType !== "teilleistung";

/** Kostenstellen des gewählten Profils; leer oder null ist das Standardprofil */
export function kostenstellenDesProfils(
  profile: readonly (ProfilKostenstellen & { id: string; isDefault: boolean })[],
  profil: string | null | undefined,
  art: Rechnungsart = {},
): ProfilKostenstellen {
  const gewaehlt = istAnzahlung(art) ? undefined : profile.find((p) => (profil ? p.id === profil : p.isDefault));
  if (!gewaehlt) return OHNE_KOSTENSTELLEN;
  const { defaultKost1Id, defaultKost2Id, gewaehlteKost1Id, gewaehlteKost2Id } = gewaehlt;
  return { defaultKost1Id, defaultKost2Id, gewaehlteKost1Id, gewaehlteKost2Id };
}

/**
 * Rechnung nach einem Wechsel der Vorgabe, etwa mit dem Markenprofil: Was die bisherige Kostenstelle trägt, auch eine
 * inzwischen archivierte, bekommt die neue, die Vorgabe des Entwurfs und jede Position für sich. Eine selbst gewählte
 * bleibt. Eine leere Position gilt nur dann als „wie die Marke“, wenn es bisher weder am Profil noch am Entwurf eine Vorgabe
 * gab. Eine Position ohne Angabe (undefined) folgt der Rechnung ohnehin.
 */
export function kostenNachWechsel<L extends { kost1Id?: string | null; kost2Id?: string | null }>(
  rechnung: Kostenvorgabe & { lines: readonly L[] },
  bisher: ProfilKostenstellen,
  neu: ProfilKostenstellen,
): Kostenvorgabe & { lines: L[] } {
  const ergebnis = { defaultKost1Id: rechnung.defaultKost1Id, defaultKost2Id: rechnung.defaultKost2Id, lines: [...rechnung.lines] };
  for (const { vorgabe, wahl, position } of FELDER) {
    if (bisher[wahl] === neu[wahl]) continue;
    const ohneVorgabe = bisher[vorgabe] === null && rechnung[vorgabe] === null;
    const wieBisher = (id: string | null | undefined) => (id === null ? ohneVorgabe : id !== undefined && id === bisher[wahl]);
    const danach = neu[vorgabe];
    if (wieBisher(rechnung[vorgabe])) ergebnis[vorgabe] = danach;
    ergebnis.lines = ergebnis.lines.map((line) => (wieBisher(line[position]) ? { ...line, [position]: danach } : line));
  }
  return ergebnis;
}
