/** Zweck eines Bankkontos in kurzen Worten, wie unter Bank bei Name und Zweck; die Finanzamt-Seite nennt ihn genauso */
export const PURPOSE_SHORT = {
  geschaeft: "Geschäftskonto",
  steuer: "Steuerkonto",
  ruecklage: "Rücklagen",
  privat: "Privatkonto",
  kreditkarte: "Kreditkarte",
  zahlungsdienstleister: "Zahlungsdienstleister",
} as const;

/** Dieselbe Wahl in der Einrichtung und unter „Name und Zweck“. */
export const ANBIETER_ZWECKE = [
  { value: "zahlungsdienstleister", label: PURPOSE_SHORT.zahlungsdienstleister },
  { value: "privat", label: PURPOSE_SHORT.privat },
] as const;

export const ANBIETER_ZWECK_HINWEIS =
  "Nutzt du das Konto auch privat, wähle Privatkonto: Haben führt dann kein Guthaben und bucht nichts von selbst. Fest ab der ersten Zuordnung oder mit Anfangsbestand.";
