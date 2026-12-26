import { getExternalBankSources } from "../../server/functions/bank-quellen.ts";
import { getEtsySettings } from "../../server/functions/etsy.ts";
import { getAmazonSpSettings } from "../../server/functions/amazon.ts";
import { getStoreConnections } from "../../server/functions/stores.ts";
import { getVividSettings } from "../../server/functions/vivid.ts";
import { getEbayLoeschmeldungen } from "../../server/functions/ebay-loeschung.ts";
import { getAbrufprotokoll } from "../../server/functions/abrufprotokoll.ts";
import { getBankVerbindungen } from "../../server/functions/bank-verbindungen.ts";
import ebayLoeschStyles from "../../styles/ebay-loeschmeldungen.css?url";
import bankStyles from "../../styles/bank.css?url";
import type { AbrufAnbieter, AbrufErgebnis } from "../../lib/abrufprotokoll.ts";

/** Erste Seite für den Loader; „Mehr anzeigen“ lädt ältere Läufe über `before` nach */
export const ERSTE_SEITE = 25;

/** Daten des Bereichs, geladen mit den übrigen Einstellungen; das Protokoll filtert der Server nach der Adresse (#2874) */
export async function ladeVerbindungen(filter: VerbindungenSuche = {}) {
  const [seite, quellen, stores, etsy, amazon, vivid, ebayLoeschungen, protokoll] = await Promise.all([
    getBankVerbindungen(),
    getExternalBankSources(),
    getStoreConnections(),
    getEtsySettings(),
    getAmazonSpSettings(),
    getVividSettings(),
    getEbayLoeschmeldungen(),
    getAbrufprotokoll({ data: { limit: ERSTE_SEITE, anbieter: filter.anbieter, ergebnis: filter.ergebnis, von: filter.von, bis: filter.bis } }),
  ]);
  return { ...seite, ...quellen, stores, etsy, amazon, vivid, ebayLoeschungen, protokoll };
}

export const verbindungenStyles = [bankStyles, ebayLoeschStyles];

export type VerbindungenDaten = Awaited<ReturnType<typeof ladeVerbindungen>>;
/** Rückleitung der Bank (#2168) in der Adresse der Einstellungen */
export type VerbindungenSuche = {
  abruf?: "ok" | "fehler";
  meldung?: string;
  wahl?: string;
  /** Filter des Abrufprotokolls (#2874); sie stehen wie über allen Listen in der Adresse */
  anbieter?: AbrufAnbieter;
  ergebnis?: AbrufErgebnis;
  von?: string;
  bis?: string;
};
