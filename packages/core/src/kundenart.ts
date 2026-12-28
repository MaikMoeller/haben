/*
 * Kundenart eines Kontakts (#781): Privatperson oder Rechtsform, gepflegt nur von Hand und nie aus Name oder USt-IdNr.
 * abgeleitet. An Steuer und Buchungen ändert sie nichts. Die Schlüssel stehen in festgeschriebenen Angeboten: nie umbenennen
 * oder entfernen. Die Rechtsform der eigenen Firma steht in rechtsform.ts.
 */
export const KUNDENARTEN = {
  ungeklaert: "Ungeklärt",
  privatperson: "Privatperson",
  einzelunternehmen: "Einzelunternehmen",
  freiberuflich: "Freiberufliche Tätigkeit",
  ek: "e. K.",
  gbr: "GbR",
  partg: "Partnerschaftsgesellschaft (PartG)",
  ohg: "OHG",
  kg: "KG",
  gmbh_co_kg: "GmbH & Co. KG",
  gmbh: "GmbH",
  ug: "UG (haftungsbeschränkt)",
  ag: "AG",
  eg: "Genossenschaft (eG)",
  verein: "Verein",
  stiftung: "Stiftung",
  oeffentlich: "Öffentliche Einrichtung",
  andere: "Andere Rechtsform",
} as const;

export type Kundenart = keyof typeof KUNDENARTEN;

export const KUNDENART_KEYS = Object.keys(KUNDENARTEN) as [Kundenart, ...Kundenart[]];
