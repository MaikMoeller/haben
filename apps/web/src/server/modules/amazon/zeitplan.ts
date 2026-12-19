import { today } from "../../today.ts";
import { berlinHour } from "../mail/index.ts";
import { schreibeAbrufLauf } from "../abrufprotokoll/index.ts";
import type { AbrufOptionen, AmazonAbrufErgebnis } from "./abruf.ts";
import { hatAmazonKonten, loadAmazonZeitplan, updateAmazonZeitplan } from "./connections.ts";
import { amazonLaufAusfuehren } from "./lauf.ts";
import { istFaellig, type LetztePruefung } from "./zeitplan-regeln.ts";

/*
 * Automatischer Amazon-Abruf (#2562): Der Scheduler prüft stündlich, ob der Zeitplan fällig ist, und startet dann
 * denselben Lauf wie der Knopf. Amazon erzeugt die Reports selbst; geprüft wird nur, ob fertige Reports bereitliegen.
 * Ein vorzeitig beendeter Lauf wird beim nächsten stündlichen Lauf fortgesetzt, ein Fehler nach etwa einem Tag erneut.
 * Der Stand liegt an amazon_sp_connections, damit ein Neustart nicht alles vergisst und die Oberfläche ihn zeigen kann.
 */

export const AMAZON_SYNC_ACTOR = "system:amazonabruf";

export interface AmazonZeitplanergebnis {
  /** false: kein Zugang, Zeitplan aus, nicht fällig oder kein Amazon-Konto */
  geprueft: boolean;
  uebernommen: number;
  fremdwaehrung: number;
  ohneKonto: number;
  mehrdeutig: number;
  nichtGeprueft: number;
  abbruch: AmazonAbrufErgebnis["abbruch"];
  fehler: string[];
}

const leer = (): AmazonZeitplanergebnis => ({
  geprueft: false,
  uebernommen: 0,
  fremdwaehrung: 0,
  ohneKonto: 0,
  mehrdeutig: 0,
  nichtGeprueft: 0,
  abbruch: null,
  fehler: [],
});

const kurz = (meldung: string) => meldung.slice(0, 500);

export async function runDueAmazonAbruf(now = new Date(), optionen: Omit<AbrufOptionen, "fortschritt" | "signal"> = {}): Promise<AmazonZeitplanergebnis> {
  const plan = await loadAmazonZeitplan();
  if (!plan?.aktiv) return leer();
  const letzte: LetztePruefung = {
    zeit: plan.lastCheckAt,
    fehlgeschlagen: plan.lastError !== null,
    unvollstaendig: plan.unvollstaendig,
  };
  if (!istFaellig(plan.intervall, letzte, now, today(now), berlinHour(now), plan.stunde)) return leer();
  // Ohne Konto würde der Lauf Reports laden und „kein Konto“ melden; der nächste Lauf nach dem Anlegen holt sie
  if (!(await hatAmazonKonten())) return leer();

  let lauf: Awaited<ReturnType<typeof amazonLaufAusfuehren>>;
  try {
    lauf = await amazonLaufAusfuehren(AMAZON_SYNC_ACTOR, optionen, { meldungen: "wichtige" }, "zeitplan");
  } catch (error) {
    // Nur ein Fehler vor dem Lauf; den Stand schreibt sonst lauf.ts für jeden Lauf, auch den von Hand gestarteten
    const meldung = `Amazon-Abruf fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`;
    await updateAmazonZeitplan(AMAZON_SYNC_ACTOR, { lastCheckAt: now, lastError: kurz(meldung), unvollstaendig: false });
    await schreibeAbrufLauf(AMAZON_SYNC_ACTOR, {
      anbieter: "amazon",
      verbindungName: "Amazon",
      ausloeser: "zeitplan",
      gestartetAm: now,
      // Die Datenbank verlangt beendet_am >= gestartet_am; bei vorgegebener Zeit (Test, Uhrensprung) kann `now` nach Date.now() liegen
      beendetAm: new Date(Math.max(now.getTime(), Date.now())),
      ergebnis: "fehler",
      meldung,
    });
    return { ...leer(), geprueft: true, fehler: [meldung] };
  }
  if (!lauf.ergebnis) {
    return { ...leer(), geprueft: true, fehler: [lauf.fehler ?? "Amazon-Abruf im Hintergrund gescheitert"] };
  }

  const e = lauf.ergebnis;
  return {
    geprueft: true,
    uebernommen: e.uebernommen.length,
    fremdwaehrung: e.fremdwaehrung.length,
    ohneKonto: e.ohneKonto.length,
    mehrdeutig: e.mehrdeutig.length,
    nichtGeprueft: e.nichtGeprueft,
    abbruch: e.abbruch,
    fehler: e.fehler,
  };
}
