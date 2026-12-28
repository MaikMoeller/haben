import type { AbrufAnbieter, AbrufAusloeser, AbrufBezug, AbrufErgebnis, AbrufKonto } from "../../../lib/abrufprotokoll.ts";
import { ohneSqlParameter } from "../../fehlertext.ts";

/** Längster Fehlertext im Protokoll; Anbieter hängen gern ganze Antworten an */
export const MELDUNG_MAX = 4000;

/**
 * Zugangsdaten aus einem Fehlertext entfernen (#2874): Anbieter geben in Meldungen manchmal den Schlüssel wieder, mit
 * dem Haben sie aufgerufen hat. Ersetzt wird, was wie ein Geheimnis aussieht; der übrige Wortlaut bleibt stehen. Die
 * Werte einer gescheiterten Abfrage fallen vorher ganz weg (fehlertext.ts).
 */
const ERSETZUNGEN: readonly (readonly [RegExp, string])[] = [
  // Authorization-Header mit Schema, auch „Authorization: token …“ und in JSON: "authorization":"Bearer …"
  [/\b(authorization|proxy-authorization)\s*[:=]\s*["']?(?:bearer|basic|token|bot|digest)\s+[^\s"',;&]+/gi, "$1: [entfernt]"],
  // Bearer- und Basic-Werte, die ohne Kopfzeile im Text stehen
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [entfernt]"],
  // Schlüsselname mit Wert, auch mit Anführungszeichen wie in JSON: "client_secret":"…", api_key=…
  [
    /(["']?)(api[-_ ]?(?:key|secret)|client[-_ ]?secret|access[-_ ]?token|refresh[-_ ]?token|id[-_ ]?token|secret[-_ ]?key|authorization|token|secret|password|passwort|pin|signatur|signature)\1\s*[:=]\s*["']?[^\s"',;&]+["']?/gi,
    "$2: [entfernt]",
  ],
  // Geheimnis in einer Adresse, etwa ?access_token=… oder &code=…
  [/([?&](?:access_token|refresh_token|id_token|code|api_key|secret)=)[^&\s]+/gi, "$1[entfernt]"],
  // PIN und TAN ohne Doppelpunkt, wie FinTS sie nennt
  [/\b(PIN|TAN)\s+\d{4,}\b/gi, "$1 [entfernt]"],
  // Typische Schlüsselformen ohne Namen
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{8,}\b/g, "[entfernt]"],
  [/\bvivid_sk_v1_[A-Za-z0-9_]{8,}\b/g, "[entfernt]"],
  [/\bAtzr\|[A-Za-z0-9._~+/=-]{8,}/g, "[entfernt]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[entfernt]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[entfernt]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[entfernt]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[entfernt]"],
];

export function bereinigeMeldung(text: string | null | undefined): string | null {
  if (!text) return null;
  const sauber = ERSETZUNGEN.reduce((wert, [muster, ersatz]) => wert.replace(muster, ersatz), ohneSqlParameter(text));
  return sauber.length > MELDUNG_MAX ? `${sauber.slice(0, MELDUNG_MAX - 1)}…` : sauber;
}

/** Was ein Lauf ins Protokoll schreibt, bevor Start, Ende und Ergebnis feststehen */
export interface AbrufLaufStamm {
  anbieter: AbrufAnbieter;
  verbindungId?: string | null;
  verbindungName?: string | null;
  ausloeser: AbrufAusloeser;
  /** Konten, die der Lauf abrufen soll; was er davon nicht holt, nennt die Zeile als `konto_offen` (#4221) */
  konten?: readonly AbrufKonto[];
}

/** Ergebnis eines Laufs für das Protokoll */
export interface AbrufBewertung {
  ergebnis: AbrufErgebnis;
  neueUmsaetze?: number;
  neueKurse?: number;
  geaenderteKurse?: number;
  meldung?: string | null;
  bezug?: AbrufBezug[];
}

/**
 * Gemeinsame Regel für Abrufe von Umsätzen: `fehler` ist ein gescheiterter Abruf, `unvollstaendig` ein Teil, der nicht
 * geprüft oder übernommen werden konnte (Konflikt, unvollständiger Zeitraum, ungeprüfter Report). Ein bloßer Hinweis
 * macht den Lauf nicht teilweise.
 */
export function bewerteUmsatzlauf({
  neu,
  fehler,
  unvollstaendig,
  meldung,
  bezug,
}: {
  neu: number;
  fehler: boolean;
  unvollstaendig: boolean;
  meldung?: string | null;
  bezug?: AbrufBezug[];
}): AbrufBewertung {
  const neueUmsaetze = Math.max(0, Math.trunc(neu));
  if (fehler && neueUmsaetze === 0) {
    return { ergebnis: "fehler", neueUmsaetze, meldung: meldung ?? "Abruf fehlgeschlagen.", bezug };
  }
  if (fehler || unvollstaendig) {
    return { ergebnis: "teilweise", neueUmsaetze, meldung: meldung ?? "Teilweise übernommen.", bezug };
  }
  return { ergebnis: neueUmsaetze > 0 ? "ok" : "nichts_neu", neueUmsaetze, meldung, bezug };
}

/** Wechselkurse zählen neu und geändert getrennt; eine Änderung ist kein neuer Kurs, aber übernommen */
export function bewerteKurslauf({ neu, geaendert }: { neu: number; geaendert: number }): AbrufBewertung {
  const neueKurse = Math.max(0, Math.trunc(neu));
  const geaenderteKurse = Math.max(0, Math.trunc(geaendert));
  return {
    ergebnis: neueKurse + geaenderteKurse > 0 ? "ok" : "nichts_neu",
    neueKurse,
    geaenderteKurse,
  };
}
