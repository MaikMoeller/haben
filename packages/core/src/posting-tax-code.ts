/**
 * Steuerschlüssel einer Buchungszeile, mit Kennzahl der Voranmeldung: USt19 (Kz 81), USt7 (86), USt0 (87, Photovoltaik nach
 * § 12 Abs. 3 UStG, #3407), frei (0 % ohne Kennzahl: freie Buchung, Rechnungen von vor #3407 und aus der Vorgänger-Buchhaltung),
 * RC (21), RC13bBau (60, Bauleistung im Inland als Leistender), Drittland (45), Steuerfrei (48), KU (Kleinunternehmer), VSt19/VSt7 (66), keineVSt,
 * RC13bEU (46/47), RC13bDrittland (84/85), RC13bInland (84/85, Bauleistung im Inland als Empfänger), VSt13b (67), IGL (41, innergemeinschaftliche Lieferung),
 * Ausfuhr (43), SteuerfreiVSt (43, § 4 Nr. 2 bis 7), IGE19/IGE7 (89/93, innergemeinschaftlicher Erwerb), VStIGE (61), EUSt (62, Einfuhrumsatzsteuer),
 * VSt16/VSt5 (66, Vorsteuer 1.7.–31.12.2020, § 28 UStG), VStAndere (66, Vorsteuer zu einem eigenen Satz am Eingangsbeleg,
 * #696; je Beleg höchstens ein solcher Satz)
 */
export type TaxCode =
  | "USt19"
  | "USt7"
  | "USt0"
  | "frei"
  | "RC"
  | "RC13bBau"
  | "Drittland"
  | "NichtSteuerbar"
  | "Steuerfrei"
  | "KU"
  | "VSt19"
  | "VSt7"
  | "VSt16"
  | "VSt5"
  | "VStAndere"
  | "keineVSt"
  | "RC13bEU"
  | "RC13bDrittland"
  | "RC13bInland"
  | "VSt13b"
  | "IGL"
  | "Ausfuhr"
  | "SteuerfreiVSt"
  | "IGE19"
  | "IGE7"
  | "VStIGE"
  | "EUSt";

/**
 * Zeilen zu einer Rechnung aus der Vorgänger-Buchhaltung (Lexoffice, sevDesk, Datenimport): Haben übernimmt sie als „regulär“
 * ohne die Steuerart des Originals, im Datenimport steht regulär 0 % für „vatfree“. 0 % kann dort also auch steuerfrei,
 * Kleinunternehmer oder Ausland sein, deshalb bleibt es ohne Kennzahl („frei“) statt Kz 87 nach § 12 Abs. 3 UStG (#3407).
 * Beträge und Konten bleiben.
 */
export function nullsatzOhneKennzahl<L extends { taxCode: TaxCode | null }>(lines: readonly L[]): L[] {
  return lines.map((line) => (line.taxCode === "USt0" ? { ...line, taxCode: "frei" } : line));
}
