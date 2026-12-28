import { withActor } from "../../db/actor.ts";
import { schema } from "../../db/index.ts";
import type { AbrufBezug, AbrufErgebnis } from "../../../lib/abrufprotokoll.ts";
import { fehlertext } from "../../fehlertext.ts";
import { type AbrufBewertung, type AbrufLaufStamm, bereinigeMeldung } from "./bewerten.ts";

export interface AbrufLaufEintrag extends AbrufLaufStamm {
  gestartetAm: Date;
  beendetAm: Date;
  ergebnis: AbrufErgebnis;
  neueUmsaetze?: number;
  neueKurse?: number;
  geaenderteKurse?: number;
  meldung?: string | null;
  bezug?: AbrufBezug[];
}

/** Bezug mit den Konten, die der Lauf nicht geholt hat; ein ganz gelungener Lauf hat keine */
function bezugMitOffenen({ ergebnis, konten = [], bezug = [] }: AbrufLaufEintrag): AbrufBezug[] {
  if (ergebnis === "ok" || ergebnis === "nichts_neu") return bezug;
  const geholt = new Set(bezug.flatMap((b) => (b.art === "konto" ? [b.kontoId] : [])));
  return [...bezug, ...konten.filter((k) => !geholt.has(k.kontoId)).map(({ kontoId, kontoName }) => ({ art: "konto_offen" as const, kontoId, kontoName }))];
}

const zahl = (n: number | undefined) => Math.max(0, Math.trunc(n ?? 0));

/**
 * Eine Zeile ins Abrufprotokoll (#2874). Ein Fehler beim Schreiben darf den Abruf nicht scheitern lassen: Der Lauf ist
 * wichtiger als sein Protokoll, der nächste Lauf schreibt wieder.
 */
export async function schreibeAbrufLauf(actor: string, eintrag: AbrufLaufEintrag): Promise<void> {
  const meldung = bereinigeMeldung(eintrag.meldung);
  try {
    await withActor(actor, (tx) =>
      tx.insert(schema.abrufLaeufe).values({
        anbieter: eintrag.anbieter,
        verbindungId: eintrag.verbindungId ?? null,
        verbindungName: eintrag.verbindungName ?? null,
        ausloeser: eintrag.ausloeser,
        gestartetAm: eintrag.gestartetAm,
        beendetAm: eintrag.beendetAm,
        ergebnis: eintrag.ergebnis,
        neueUmsaetze: zahl(eintrag.neueUmsaetze),
        neueKurse: zahl(eintrag.neueKurse),
        geaenderteKurse: zahl(eintrag.geaenderteKurse),
        meldung: meldung ?? (eintrag.ergebnis === "fehler" ? "Abruf fehlgeschlagen." : eintrag.ergebnis === "teilweise" ? "Teilweise übernommen." : null),
        bezug: bezugMitOffenen(eintrag),
      }),
    );
  } catch (error) {
    console.error("Abrufprotokoll konnte nicht geschrieben werden", error);
  }
}

/**
 * Führt einen Abruf aus und schreibt danach eine Zeile: Ergebnis und Zählung liefert `bewerten`, eine Ausnahme wird als
 * Fehler festgehalten und weitergereicht. Damit schreiben Zeitplan und Hand-Abruf über dieselbe Funktion.
 */
export async function mitAbrufprotokoll<T>(
  actor: string,
  stamm: AbrufLaufStamm,
  lauf: () => Promise<T>,
  bewerten: (ergebnis: T) => AbrufBewertung,
): Promise<T> {
  const gestartetAm = new Date();
  try {
    const ergebnis = await lauf();
    const bewertung = bewerteOderNull(bewerten, ergebnis);
    if (bewertung) await schreibeAbrufLauf(actor, { ...stamm, gestartetAm, beendetAm: new Date(), ...bewertung });
    return ergebnis;
  } catch (error) {
    await schreibeAbrufLauf(actor, {
      ...stamm,
      gestartetAm,
      beendetAm: new Date(),
      ergebnis: "fehler",
      meldung: fehlertext(error),
    });
    throw error;
  }
}

/** Eine fehlerhafte Bewertung darf den Abruf nicht scheitern lassen */
function bewerteOderNull<T>(bewerten: (ergebnis: T) => AbrufBewertung, ergebnis: T): AbrufBewertung | null {
  try {
    return bewerten(ergebnis);
  } catch (error) {
    console.error("Abrufprotokoll: Bewertung des Laufs fehlgeschlagen", error);
    return null;
  }
}
