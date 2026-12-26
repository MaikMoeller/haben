import { z } from "zod";
import { bwaJahr } from "../../../lib/bwa-auswahl.ts";
import { ERSTES_JAHR, LETZTES_JAHR } from "../../../lib/jahre.ts";
import { McpError } from "./tokens.ts";

/*
 * Zeitraum als Eingabe der Werkzeuge bwa und kunden: JJJJ, JJJJ-MM oder JJJJ-Q1 bis JJJJ-Q4. Heraus kommt die Auswahl, wie sie
 * in der Adresse der Seite steht (lib/bwa-auswahl.ts), damit Zahlen und Link denselben Zeitraum meinen.
 */

/** Jahr, Monat oder Quartal; welche Jahre es gibt, prüft `zeitraumWahl` */
const ZEITRAUM = /^(\d{4})(?:-(?:(0[1-9]|1[0-2])|Q([1-4])))?$/;

export const zeitraumInput = z.string().regex(ZEITRAUM);

/** Jahr und Quartal im Wirtschaftsjahr, ein Monat nach dem Kalender und deshalb im Wirtschaftsjahr, das ihn enthält */
export function zeitraumWahl(eingabe: string, beginnMonat: number): { jahr: number; zeitraum: string } {
  const [, kalenderjahr, monat, quartal] = ZEITRAUM.exec(eingabe) ?? [];
  const jahr = monat ? bwaJahr(`${eingabe}-01`, beginnMonat) : Number(kalenderjahr);
  if (jahr < ERSTES_JAHR || jahr > LETZTES_JAHR)
    throw new McpError(`Zeitraum „${eingabe}“ ungültig, Haben rechnet mit den Jahren ${ERSTES_JAHR} bis ${LETZTES_JAHR}.`);
  return { jahr, zeitraum: monat ? `m${Number(monat)}` : quartal ? `q${quartal}` : "jahr" };
}
