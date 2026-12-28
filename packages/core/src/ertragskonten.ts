import { ACCOUNTS, type Kontenrahmen } from "./kontenplan.ts";
import type { BasisPoints } from "./money.ts";
import type { TaxTreatment } from "./treatment.ts";

/*
 * Eigene Erlöskonten (#1281): Statt einer Ausgabekategorie haben sie eines der eingebauten Ertragskonten als Elternkonto und
 * erben von ihm Steuersatz, Behandlung, Kennzahl, EÜR-Zeile und E-Bilanz-Position.
 *
 * Ein Elternkonto gibt es nur, wo die Steuerberatung aus dem DATEV-Stapel dieselbe Kennzahl liest wie Haben. Für Nullsteuersatz,
 * § 13b, Drittland, Ausfuhr, innergemeinschaftliche Lieferung und steuerfrei mit Vorsteuerabzug hängt sie bei DATEV an der
 * Funktion genau eines Kontos (etwa 8120/4120, 8336/4336); auf einer eigenen Nummer ginge sie verloren.
 */

const ertragKonto = (konto: (a: (typeof ACCOUNTS)[Kontenrahmen]) => string) => ({ SKR03: konto(ACCOUNTS.SKR03), SKR04: konto(ACCOUNTS.SKR04) });

/** Schlüssel stehen in own_accounts.parent_category neben denen der Ausgabekategorien: nie umbenennen */
export const ERTRAG_ELTERN = {
  erloese19: { label: "Erlöse 19 % USt", ...ertragKonto((a) => a.erloese[1900]) },
  erloese7: { label: "Erlöse 7 % USt", ...ertragKonto((a) => a.erloese[700]) },
  erloeseSteuerfrei: { label: "Steuerfreie Erlöse (§ 4 Nr. 8–29 UStG)", ...ertragKonto((a) => a.erloeseSonder.steuerfrei) },
  erloeseKleinunternehmer: { label: "Erlöse als Kleinunternehmer (§ 19 UStG)", ...ertragKonto((a) => a.erloeseSonder.kleinunternehmer) },
  sonstigeErtraege: { label: "Sonstige betriebliche Erträge", ...ertragKonto((a) => a.sonstigeErtraege) },
} as const;

export type ErtragEltern = keyof typeof ERTRAG_ELTERN;

export const istErtragEltern = (parent: string): parent is ErtragEltern => Object.hasOwn(ERTRAG_ELTERN, parent);

/**
 * Nummern je Elternkonto nach dem DATEV-Kontenrahmen SKR03 und SKR04, gültig für 2026 (Art.-Nr. 11174 und 11175). Bei 19 %, 7 % und
 * steuerfrei nur Unterkonten mit derselben Automatik (AM): Auf anderen Nummern fehlte der Steuerberatung die Kennzahl. Für
 * Kleinunternehmer gibt es keine Unterkonten der Funktion von 8192/4184; sie melden keine Kennzahlen, deshalb gehen dort die Nummern
 * ohne steuerliche Bedeutung. Bei den sonstigen Erträgen fehlen die Nummern verbundener Unternehmen (8606, 4832) und alle, die von
 * einem Konto davor die Kennzeichen für Gewerbe- und Körperschaftsteuer erben (4853, 4854 von 4852).
 */
const NUMMERN: Record<Kontenrahmen, Record<ErtragEltern, string>> = {
  SKR03: {
    erloese19: "8401-8419 8449 8519",
    erloese7: "8301-8309 8334",
    erloeseSteuerfrei: "8101-8105 8110 8160 8165 8514",
    erloeseKleinunternehmer: "8000-8099 8201-8289 8291-8299 8350-8399 8450-8499 8510 8520-8570",
    sonstigeErtraege: "8605 8615-8624",
  },
  SKR04: {
    erloese19: "4401-4419 4449 4569",
    erloese7: "4301-4309 4334",
    erloeseSteuerfrei: "4101-4105 4110 4160 4165 4564",
    erloeseKleinunternehmer: "4000-4099 4201-4289 4291-4299 4350-4399 4450-4499 4510-4560 4570",
    sonstigeErtraege: "4831 4835",
  },
};

const bereiche = (kontenrahmen: Kontenrahmen, eltern: ErtragEltern): [number, number][] =>
  NUMMERN[kontenrahmen][eltern]
    .split(" ")
    .map((teil) => teil.split("-").map(Number))
    .map(([von, bis = von]) => [von!, bis!]);

/** Alle Nummern, die unter dem Elternkonto gehen */
export const ertragNummern = (kontenrahmen: Kontenrahmen, eltern: ErtragEltern): string[] =>
  bereiche(kontenrahmen, eltern).flatMap(([von, bis]) => Array.from({ length: bis - von + 1 }, (_, i) => String(von + i)));

/** Die Bereiche als Text: „8301 bis 8309 und 8334“ */
export function ertragNummernText(kontenrahmen: Kontenrahmen, eltern: ErtragEltern): string {
  const teile = bereiche(kontenrahmen, eltern).map(([von, bis]) => (von === bis ? String(von) : `${von} bis ${bis}`));
  return `${teile.slice(0, -1).join(", ")} und ${teile.at(-1)}`;
}

/** Unterkonten mit Umsatzsteuer-Automatik (AM), auf denen der DATEV-Stapel die Automatik aufhebt wie auf dem Elternkonto */
export const ertragKontenMitAutomatik = (kontenrahmen: Kontenrahmen): string[] =>
  (["erloese19", "erloese7"] as const).flatMap((eltern) => ertragNummern(kontenrahmen, eltern));

/** Elternkonto, das ein eigenes Konto an einer Rechnungsposition haben muss; null, wo es keins gibt */
export function ertragElternDerRechnung(treatment: TaxTreatment, rate: BasisPoints): ErtragEltern | null {
  if (treatment === "steuerfrei") return "erloeseSteuerfrei";
  if (treatment === "kleinunternehmer") return "erloeseKleinunternehmer";
  if (treatment !== "regulaer") return null;
  return rate === 1900 ? "erloese19" : rate === 700 ? "erloese7" : null;
}
