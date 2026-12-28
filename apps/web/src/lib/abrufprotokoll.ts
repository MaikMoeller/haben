/** Anbieter, Auslöser und Ergebnisse des Abrufprotokolls (#2874); die Oberfläche und das Schema teilen diese Listen */
export const ABRUF_ANBIETER = ["amazon", "etsy", "paypal", "stripe", "ebay", "bank", "wechselkurse"] as const;
export type AbrufAnbieter = (typeof ABRUF_ANBIETER)[number];

export const ABRUF_AUSLOESER = ["zeitplan", "hand"] as const;
export type AbrufAusloeser = (typeof ABRUF_AUSLOESER)[number];

export const ABRUF_ERGEBNISSE = ["ok", "nichts_neu", "teilweise", "fehler"] as const;
export type AbrufErgebnis = (typeof ABRUF_ERGEBNISSE)[number];

/** Ein Konto, das ein Lauf abrufen sollte */
export interface AbrufKonto {
  kontoId: string;
  kontoName: string;
}

/** Was ein Lauf übernommen und welche Konten er nicht geholt hat (`konto_offen`, #4221), als Momentaufnahme für die Anzeige; Konten und Amazon-Reports ohne Fremdschlüssel */
export type AbrufBezug =
  | ({ art: "konto"; von: string | null; bis: string | null; neu: number } & AbrufKonto)
  | ({ art: "konto_offen" } & AbrufKonto)
  | {
      art: "amazon_report";
      reportId: string;
      settlementId: string | null;
      marketplace: string | null;
      von: string | null;
      bis: string | null;
      ergebnis: string;
      kontoId: string | null;
    };

export const ANBIETER_LABEL: Record<AbrufAnbieter, string> = {
  amazon: "Amazon",
  etsy: "Etsy",
  paypal: "PayPal",
  stripe: "Stripe",
  ebay: "eBay",
  bank: "Bank",
  wechselkurse: "Wechselkurse",
};

export const AUSLOESER_LABEL: Record<AbrufAusloeser, string> = {
  zeitplan: "Zeitplan",
  hand: "Von Hand",
};

export const ERGEBNIS_LABEL: Record<AbrufErgebnis, string> = {
  ok: "OK",
  nichts_neu: "Nichts Neues",
  teilweise: "Teilweise",
  fehler: "Fehlgeschlagen",
};

export const ERGEBNIS_TON: Record<AbrufErgebnis, "ok" | "neutral" | "warn" | "danger"> = {
  ok: "ok",
  nichts_neu: "neutral",
  teilweise: "warn",
  fehler: "danger",
};

/** Ergebnis eines Amazon-Reports, wie es im Bezug des Protokolls steht */
export const AMAZON_REPORT_LABEL: Record<string, string> = {
  uebernommen: "Übernommen",
  fremdwaehrung: "Fremdwährung",
  kein_konto: "Kein Konto",
  mehrdeutig: "Mehrere Konten",
  fehler: "Fehler",
  kein_kurs: "Kurs fehlt",
};

/** Zahl der neuen Umsätze bzw. Kurse für die Zeile im Protokoll */
export function neueText(anbieter: AbrufAnbieter, neueUmsaetze: number, neueKurse: number, geaenderteKurse: number): string {
  if (anbieter === "wechselkurse") {
    if (neueKurse === 0 && geaenderteKurse === 0) return "Keine neuen Kurse";
    const teile = [
      ...(neueKurse > 0 ? [`${neueKurse.toLocaleString("de-DE")} ${neueKurse === 1 ? "neuer Kurs" : "neue Kurse"}`] : []),
      ...(geaenderteKurse > 0 ? [`${geaenderteKurse.toLocaleString("de-DE")} ${geaenderteKurse === 1 ? "geänderter Kurs" : "geänderte Kurse"}`] : []),
    ];
    return teile.join(", ");
  }
  if (neueUmsaetze === 0) return "Keine neuen Transaktionen";
  return `${neueUmsaetze.toLocaleString("de-DE")} ${neueUmsaetze === 1 ? "neue Transaktion" : "neue Transaktionen"}`;
}
