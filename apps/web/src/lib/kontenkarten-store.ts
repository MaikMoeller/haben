import type { KontoZugang } from "./kontenkarten.ts";

/* Zugänge von App Store und Google Play für die Kartenleiste (#2900), ohne Serverfunktionen, damit Tests sie laden können */

/** Der Zugang, den „Jetzt abrufen“ am Konto abruft: ein Store holt seine Berichte selbst und hat am Konto keinen Abruf */
export function abrufZugang<Z extends { art: string }>(zugang: Z | null | undefined): Z | null {
  return zugang && zugang.art !== "store" ? zugang : null;
}

type StoreVerbindung = {
  /** „appstore“ oder „googleplay“, zugleich der Anbieter des Kontos */
  store: string;
  /** Wie der Store heißt: „App Store“, „Google Play“ */
  label: string;
  lastSyncAt: Date | string | null;
  lastError: string | null;
};

type StoreKonto = { id: string; purpose: string; provider: string | null; createdAt: Date | string };

/**
 * Je Store-Verbindung mit Konto ein Zugang. Das Konto ist das älteste Zahlungsdienstleister-Konto des Stores, in das auch der
 * Import der Berichte schreibt (stores/import.ts). Der Stand ist der letzte Abruf ohne Fehler: Zwischen zwei Monatsberichten
 * hält ein gelungener Abruf das Konto aktuell, ohne dass Haben wissen müsste, wann der nächste Bericht fällig ist. Ein
 * fehlgeschlagener Abruf zählt nicht, auch wenn der Zeitplan ihn als Abruf vermerkt (stores/sync.ts, runDueStoreSyncs).
 */
export function storeZugaenge(stores: readonly StoreVerbindung[], accounts: readonly StoreKonto[]): KontoZugang[] {
  return stores.flatMap((s) => {
    const konto = accounts
      .filter((a) => a.purpose === "zahlungsdienstleister" && a.provider === s.store)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0];
    if (!konto) return [];
    return [
      {
        bankAccountId: konto.id,
        art: "store" as const,
        verbindungId: s.store,
        weg: s.label,
        lastSyncAt: s.lastError ? null : s.lastSyncAt,
        fehler: s.lastError,
      },
    ];
  });
}
