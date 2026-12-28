/** Herkunft einer Journalbuchung */
export const JOURNAL_SOURCE = {
  // Eigene Buchung neben dem Beleg, wenn dessen Leistung beim Buchen noch nicht ausgeführt war (#693)
  freigabe: "Vorsteuerfreigabe",
  // Zahlung eines bar oder privat bezahlten Belegs, der früher gebucht ist (#2147)
  belegzahlung: "Zahlung zum Beleg",
  invoice: "Rechnung",
  document: "Beleg",
  allocation: "Bank",
  asset: "Anlage",
  fahrzeug: "Fahrzeug",
  fahrtenbuch: "Fahrtenbuch",
  pauschale: "Pauschale",
  pauschaleArbeitszimmer: "Arbeitszimmer",
  kasse: "Kasse",
  ausbuchung: "Ausbuchung",
  manuell: "Manuell",
  eroeffnung: "Eröffnung",
  ausschuettung: "Ausschüttung",
  lohn: "Lohn",
  import: "Import",
  verrechnung: "Verrechnung",
} as const;
export type JournalSource = keyof typeof JOURNAL_SOURCE;
