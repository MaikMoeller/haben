import { isEinzelunternehmen, kalenderjahr, steuerRuecklage, type BasisPoints, type Cents, type Ruecklage } from "@haben/core";
import { gezahlteSteuern } from "../bank/index.ts";
import { gewinnImJahr } from "../finanzamt/index.ts";
import { loadCompany } from "../stammdaten/index.ts";
import { offeneUmsatzsteuer, type OffeneUmsatzsteuer } from "../umsatzsteuer/index.ts";
import { kontostaende, type Kontostand } from "./konten.ts";
import { angemeldeteSondervorauszahlungen } from "./umsatzsteuer.ts";

/*
 * Steuer-Rücklage (#1629): was ein Einzelunternehmer für Einkommensteuer und Umsatzsteuer zurücklegen sollte und ob Steuer-
 * und Rücklagekonten dafür reichen. Eine Schätzung mit eigenem Prozentsatz vom Gewinn, denn eine Einkommensteuer rechnet
 * Haben nicht (#2739). Nur Lesen, keine Buchung. GmbH und UG: #3647.
 */

/** Steuern auf den Gewinn der Person: Einkommensteuer mit Soli und Kirchensteuer (§ 51a EStG, § 1 SolZG) */
const PERSON_STEUERN = ["est", "soli", "kist"] as const;

export interface SteuerRuecklageBericht {
  /** Laufendes Jahr; Steuer früherer Jahre steht nicht darin */
  jahr: number;
  /** Eigener Prozentsatz vom Gewinn; null = noch keiner eingetragen */
  satz: BasisPoints | null;
  gewinn: Cents;
  /** Für das Jahr zugeordnete Einkommensteuer, Soli und Kirchensteuer, Erstattungen abgezogen */
  gezahlt: Cents;
  /** Nach den persönlichen Angaben sind keine Vorauszahlungen festgesetzt: Die ganze Steuer kommt mit dem Bescheid */
  keineVorauszahlungen: boolean;
  /** Gewerbebetrieb: Gewerbesteuer kommt dazu, sie steht nicht in der Rechnung */
  gewerbe: boolean;
  umsatzsteuer: OffeneUmsatzsteuer;
  /** Angemeldet, noch nicht gezahlt; in der Zahllast der Übersicht steht sie nicht */
  sondervorauszahlungen: { jahr: number; betrag: Cents }[];
  /** Steuer- und Rücklagekonten */
  konten: Pick<Kontostand, "id" | "name" | "stand" | "datum">[];
  /** Summe ihrer bekannten Stände; null, wenn keiner bekannt ist */
  vorhanden: Cents | null;
  /** null ohne Prozentsatz */
  ergebnis: Ruecklage | null;
}

/** null außerhalb des Einzelunternehmens; `heute` als JJJJ-MM-TT */
export async function steuerRuecklageBericht(heute: string): Promise<SteuerRuecklageBericht | null> {
  const company = await loadCompany();
  if (!isEinzelunternehmen(company.rechtsform)) return null;
  const jahr = kalenderjahr(heute);
  const [{ gewinn }, zahlungen, umsatzsteuer, sondervorauszahlungen, staende] = await Promise.all([
    gewinnImJahr(company, jahr),
    gezahlteSteuern(PERSON_STEUERN, [jahr]),
    offeneUmsatzsteuer(heute),
    angemeldeteSondervorauszahlungen(heute),
    kontostaende(heute),
  ]);
  // Vorauszahlungen mindern die Steuer des Jahres, für das sie festgesetzt sind (§ 37 Abs. 1, § 36 Abs. 2 Nr. 1 EStG)
  const gezahlt = PERSON_STEUERN.reduce((summe, art) => summe + (zahlungen.get(`${art}-${jahr}`) ?? 0), 0);
  const konten = staende.konten.filter((k) => k.zweck === "steuer" || k.zweck === "ruecklage");
  const bekannt = konten.flatMap((k) => (k.stand === null ? [] : [k.stand]));
  const vorhanden = bekannt.length === 0 ? null : bekannt.reduce((summe, stand) => summe + stand, 0);
  const satz = company.taxpayer.ruecklageSatz ?? null;
  const ust = sondervorauszahlungen.reduce((summe, s) => summe + s.betrag, umsatzsteuer.betrag);
  return {
    jahr,
    satz,
    gewinn,
    gezahlt,
    keineVorauszahlungen: company.taxpayer.keineVorauszahlungen ?? false,
    gewerbe: company.einkunftsart === "gewerbe",
    umsatzsteuer,
    sondervorauszahlungen,
    konten: konten.map(({ id, name, stand, datum }) => ({ id, name, stand, datum })),
    vorhanden,
    ergebnis: satz === null ? null : steuerRuecklage({ gewinn, satz, gezahlt, umsatzsteuer: ust, vorhanden }),
  };
}
