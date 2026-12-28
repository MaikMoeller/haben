import { DARLEHEN_KONTEN, type Darlehen, darlehenZinskonto } from "./darlehen.ts";
import type { EigenesKonto } from "./direkt-kategorie.ts";
import { ACCOUNTS, type Kontenrahmen } from "./kontenplan.ts";
import { bereicheAlsText, nummernAusBereichen } from "./kontonummern-bereiche.ts";
import type { Cents } from "./money.ts";
import { isEinzelunternehmen, type Rechtsform } from "./rechtsform.ts";

/*
 * Eigene Zins- und Privatkonten (#3593): Wie eigene Erlöskonten (ertragskonten.ts) haben sie eines der eingebauten Konten als
 * Elternkonto und zählen für EÜR, Gewerbesteuer, BWA und Bilanz wie dieses.
 *
 * Kein Elternkonto sind die Zinsen zur Finanzierung des Anlagevermögens (2126 bzw. 7326): Das nächste Konto ist schon belegt, und auf
 * jeder anderen Nummer stünden sie in der EÜR der Steuerberatung bei den übrigen Schuldzinsen.
 */

const zinsKonto = (konto: "zinsenKurzfristig" | "zinsenLangfristig") => ({ SKR03: DARLEHEN_KONTEN.SKR03[konto], SKR04: DARLEHEN_KONTEN.SKR04[konto] });
const konto = (name: "zinsertraege" | "privatentnahmen" | "privateinlagen") => ({ SKR03: ACCOUNTS.SKR03[name], SKR04: ACCOUNTS.SKR04[name] });

/** Schlüssel stehen in own_accounts.parent_category neben denen der Ausgabekategorien und Ertragskonten: nie umbenennen */
export const ZINS_PRIVAT_ELTERN = {
  zinsenKurzfristig: { label: "Zinsen für kurzfristige Verbindlichkeiten", ...zinsKonto("zinsenKurzfristig") },
  zinsenLangfristig: { label: "Zinsen für langfristige Verbindlichkeiten", ...zinsKonto("zinsenLangfristig") },
  zinsertraege: { label: "Zinserträge", ...konto("zinsertraege") },
  privatentnahmen: { label: "Privatentnahmen", ...konto("privatentnahmen") },
  privateinlagen: { label: "Privateinlagen", ...konto("privateinlagen") },
} as const;

export type ZinsPrivatEltern = keyof typeof ZINS_PRIVAT_ELTERN;

export const istZinsPrivatEltern = (parent: string): parent is ZinsPrivatEltern => Object.hasOwn(ZINS_PRIVAT_ELTERN, parent);

const PRIVAT: readonly ZinsPrivatEltern[] = ["privatentnahmen", "privateinlagen"];

/**
 * Elternkonten der Rechtsform: Eigene Privatkonten gibt es nur im Einzelunternehmen. GmbH und UG haben kein Privat, und in der GbR
 * trennt Haben Einlagen und Entnahmen schon je Gesellschafter; 1801 und 1891 dürfen dort seit 2019 nicht bebucht werden (Fußnote 22
 * des DATEV-Kontenrahmens).
 */
export const zinsPrivatEltern = (rechtsform: Rechtsform): ZinsPrivatEltern[] =>
  (Object.keys(ZINS_PRIVAT_ELTERN) as ZinsPrivatEltern[]).filter((eltern) => isEinzelunternehmen(rechtsform) || !PRIVAT.includes(eltern));

/**
 * Nummern je Elternkonto nach dem DATEV-Kontenrahmen SKR03 und SKR04, gültig für 2026 (Art.-Nr. 11174 und 11175): Konten mit derselben
 * Bedeutung und die freien Nummern dahinter. Bei den Zinsen 2100 bzw. 7300 „Zinsen und ähnliche Aufwendungen“ und 2118 bzw. 7318
 * „Zinsen auf Kontokorrentkonten“. Es fehlen verbundene Unternehmen und Gesellschafter, Zinsen für Gebäude (2125, 7325, Anlagevermögen),
 * nach der AO und steuerfreie Zinsen, weil DATEV sie anders auswertet.
 */
const NUMMERN: Record<Kontenrahmen, Record<ZinsPrivatEltern, string>> = {
  SKR03: {
    zinsenKurzfristig: "2100-2101 2118",
    zinsenLangfristig: "2100-2101 2121-2122",
    zinsertraege: "2651-2652 2680-2681",
    privatentnahmen: "1801-1809",
    privateinlagen: "1891-1899",
  },
  SKR04: {
    zinsenKurzfristig: "7300-7301 7318",
    zinsenLangfristig: "7300-7301 7321-7322",
    zinsertraege: "7101-7102 7110-7114 7120-7128",
    privatentnahmen: "2101-2129",
    privateinlagen: "2181-2199",
  },
};

export const zinsPrivatNummern = (kontenrahmen: Kontenrahmen, eltern: ZinsPrivatEltern): string[] => nummernAusBereichen(NUMMERN[kontenrahmen][eltern]);

export const zinsPrivatNummernText = (kontenrahmen: Kontenrahmen, eltern: ZinsPrivatEltern): string => bereicheAlsText(NUMMERN[kontenrahmen][eltern]);

/** Elternkonto des Zinskontos an einem Darlehen; null zur Finanzierung von Anlagevermögen */
export function zinsElternDesDarlehens(darlehen: Darlehen): ZinsPrivatEltern | null {
  const zinskonto = darlehenZinskonto(darlehen, "SKR03");
  return (["zinsenKurzfristig", "zinsenLangfristig"] as const).find((eltern) => ZINS_PRIVAT_ELTERN[eltern].SKR03 === zinskonto) ?? null;
}

/** Elternkonto, das ein eigenes Konto beim direkten Buchen eines Bankumsatzes haben muss; null, wo es keins gibt */
export function zinsPrivatElternDerBuchung(kind: string, amount: Cents, rechtsform: Rechtsform): ZinsPrivatEltern | null {
  if (kind === "zinsertrag") return "zinsertraege";
  if (kind === "verzugszinsGezahlt") return "zinsenKurzfristig";
  if (kind !== "privat" || !isEinzelunternehmen(rechtsform)) return null;
  return amount < 0 ? "privatentnahmen" : "privateinlagen";
}

/** Buchungsart mit dem eigenen Konto dahinter, etwa „Privat: Haushalt (1801)“; ohne eigenes Konto die Buchungsart allein */
export const mitEigenemKonto = (text: string, konto: Pick<EigenesKonto, "account" | "name"> | null | undefined): string =>
  konto ? `${text}: ${konto.name} (${konto.account})` : text;
