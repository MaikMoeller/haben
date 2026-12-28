import {
  type Cents,
  type DirectSuggestion,
  type MatchTransaction,
  type OwnAccount,
  suggestLohnsteuer,
  suggestSozialversicherung,
  suggestStammeinlage,
} from "@haben/core";
import { offeneEinlage } from "../buchhaltung/index.ts";
import { lstaZahlbetraege } from "../lohn/index.ts";
import { offeneSvBeitraege } from "./sv-offen.ts";

/** Offene Beträge, an denen die Vorschläge aus Lohn und Stammkapital hängen */
export interface RegelStand {
  lohnsteuer: Awaited<ReturnType<typeof lstaZahlbetraege>>;
  svOffen: Cents;
  einlageOffen: Cents;
}

export async function regelStand(): Promise<RegelStand> {
  return { lohnsteuer: await lstaZahlbetraege(), svOffen: await offeneSvBeitraege(), einlageOffen: await offeneEinlage() };
}

/**
 * Vorschlag ohne Rechnung und Beleg für Liste und Detailansicht, nach den Kontozwecken und vor dem Gelernten: Lastschrift des
 * Finanzamts über eine Lohnsteuer-Anmeldung, Abbuchung der Minijob-Zentrale, Einzahlung auf das Stammkapital (#4172)
 */
export function regelVorschlag(tx: MatchTransaction, konto: OwnAccount | undefined, stand: RegelStand): DirectSuggestion | null {
  return (
    suggestLohnsteuer(tx, stand.lohnsteuer) ??
    suggestSozialversicherung(tx, stand.svOffen) ??
    (konto ? suggestStammeinlage(tx, stand.einlageOffen, konto) : null)
  );
}
