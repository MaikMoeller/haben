import {
  HORIZONT_KEYS,
  HORIZONTE,
  LIQUIDITAET_QUELLEN,
  SICHERHEITEN,
  STANDARD_HORIZONT,
  unterschreitungText,
  type Horizont,
  type LiquiditaetsPosten,
  type Stand,
} from "@haben/core";
import { z } from "zod";
import { ALTER_KONTOSTAND_TAGE, berichtUnterschreitung, liquiditaetsvorschau, type Kontostand } from "../liquiditaet/index.ts";
import { limitSchema, offsetSchema, seite } from "./seite.ts";

/*
 * Werkzeug liquiditaet (#1381): die Liquiditätsvorschau der Seite Auswertungen › Liquidität mit denselben Schaltern, dazu
 * die Warnung vor dem Mindestbestand im gewählten Horizont wie der Hinweis der Seite. Je Konto nur Name, Stand und Tag des
 * Stands, keine IBAN; Lohn steht ohne Namen als Summe je Zahltag (core/liquiditaet-lohn.ts).
 */

export const liquiditaetInput = {
  horizont: z
    .enum(HORIZONT_KEYS)
    .default(STANDARD_HORIZONT)
    .describe(`Wie weit voraus: ${HORIZONT_KEYS.map((h) => `${h} = ${HORIZONTE[h].label}`).join(", ")} (Standard ${STANDARD_HORIZONT})`),
  ueberfaellige: z.boolean().default(true).describe("Überfällige Forderungen einrechnen (Standard true), wie der Schalter der Seite"),
  limit: limitSchema,
  offset: offsetSchema,
};

const OHNE_KONTOSTAND = "Für kein Konto im Startwert ist ein Kontostand bekannt: Die Vorschau beginnt bei 0 € und warnt nicht vor dem Mindestbestand.";

const euro = (cents: number) => Math.round(cents) / 100;
const stand = (s: Stand) => ({ datum: s.datum, stand: euro(s.stand) });

/** Posten mit lesbarer Quelle und Sicherheit; exportiert für den Test des Vermerks „privat“ */
export function postenAusgabe(p: LiquiditaetsPosten) {
  return {
    datum: p.datum,
    betrag: euro(p.betrag),
    richtung: p.richtung === "ein" ? "eingang" : "ausgang",
    text: p.text,
    quelle: { art: LIQUIDITAET_QUELLEN[p.quelle.art], id: p.quelle.id || null },
    sicherheit: SICHERHEITEN[p.sicherheit],
    ueberfaellig: p.ueberfaellig === true,
    ...(p.faellig ? { faellig: p.faellig } : {}),
    // Der Termin „datum“ ist der erwartete Zahltag; hier steht dazu die Fälligkeit und was der Kunde im Schnitt später zahlt (#2759)
    ...(p.zahlungsverhalten ? { zahlungsverhalten: { faelligkeit: p.zahlungsverhalten.faellig, tageNachFaelligkeit: p.zahlungsverhalten.tage } } : {}),
    privat: p.privat === true,
  };
}

/** Warnung zum Konto, wie der Hinweis oben auf der Seite: ohne Stand fehlt es im Startwert, ein alter Stand macht ihn unsicher */
function kontoWarnung(k: Kontostand): string | null {
  if (k.stand === null) return "Kein Kontostand bekannt; das Konto fehlt im Startwert.";
  if (k.alt && k.datum) return `Kontostand vom ${k.datum}, älter als ${ALTER_KONTOSTAND_TAGE} Tage.`;
  return null;
}

function konto(k: Kontostand) {
  const warnung = kontoWarnung(k);
  return {
    name: k.name,
    zweck: k.zweck,
    imStartwert: k.zweck !== "ruecklage",
    stand: k.stand === null ? null : euro(k.stand),
    datum: k.datum,
    offeneUmsaetze: k.offeneUmsaetze,
    ...(warnung ? { warnung } : {}),
  };
}

/** Pfad der Seite mit denselben Schaltern; Standardwerte bleiben aus der Adresse wie auf der Seite */
function pfad(horizont: Horizont, ueberfaellige: boolean): string {
  const suche = new URLSearchParams();
  if (horizont !== STANDARD_HORIZONT) suche.set("horizont", horizont);
  if (!ueberfaellige) suche.set("ueberfaellige", "false");
  const query = suche.toString();
  return `/auswertungen/liquiditaet${query ? `?${query}` : ""}`;
}

export async function liquiditaet(
  { horizont, ueberfaellige, limit, offset }: { horizont: Horizont; ueberfaellige: boolean; limit: number; offset: number },
  today: string,
  link: (path: string) => string,
) {
  const bericht = await liquiditaetsvorschau(today, horizont, { ueberfaellige });
  const { vorschau, konten, mindestbestand } = bericht;
  const w = berichtUnterschreitung(bericht);
  const { eintraege, ...blatt } = seite(
    vorschau.zeitraeume.flatMap((z) => z.posten),
    limit,
    offset,
  );
  return {
    heute: vorschau.heute,
    bis: vorschau.bis,
    horizont,
    ueberfaelligeForderungen: ueberfaellige,
    zusammenfassung: {
      start: euro(vorschau.start),
      ende: euro(vorschau.ende),
      tiefpunkt: stand(vorschau.tiefpunkt),
      eingaenge: euro(vorschau.eingaenge),
      ausgaenge: euro(vorschau.ausgaenge),
      ruecklage: euro(konten.ruecklage),
    },
    mindestbestand:
      mindestbestand === null
        ? null
        : {
            betrag: euro(mindestbestand),
            unterschritten: w ? { datum: w.datum, stand: euro(w.stand), fehlt: euro(w.fehlt), text: Object.values(unterschreitungText(w)).join(". ") } : null,
          },
    hinweise: [...(konten.bekannt ? [] : [OHNE_KONTOSTAND]), ...bericht.hinweise],
    konten: konten.konten.map(konto),
    zeitraeume: vorschau.zeitraeume.map((z) => ({
      von: z.von,
      bis: z.bis,
      anfang: euro(z.anfang),
      eingaenge: euro(z.eingaenge),
      ausgaenge: euro(z.ausgaenge),
      ende: euro(z.ende),
      tiefpunkt: stand(z.tiefpunkt),
      anzahlPosten: z.posten.length,
    })),
    ...blatt,
    posten: eintraege.map(postenAusgabe),
    link: link(pfad(horizont, ueberfaellige)),
  };
}
