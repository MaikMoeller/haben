import { type KontoZugang, VERALTET_TAGE } from "./kontenkarten.ts";

/*
 * Zugänge von Etsy Payments und Amazon für die Kartenleiste (#3138), ohne Serverfunktionen, damit Tests sie laden können. Wie bei
 * App Store und Google Play (#2900) hält ein Abruf ohne Fehler das Konto aktuell. Anders als dort richtet sich die Frist nach dem
 * eingestellten Rhythmus: Rhythmus plus sieben Tage. Der Rhythmus ist die eigene Einstellung und keine Annahme darüber, wann
 * der Anbieter liefert.
 */

type Konto = { id: string; purpose: string; provider: string | null; createdAt: Date | string; excludedAt?: Date | string | null };

/**
 * Längster Abstand zweier Abrufe in Tagen, nach den Regeln, nach denen der Zeitplan abruft (etsy/abruf-regeln.ts): stündlich
 * und täglich höchstens ein Tag, wöchentlich sieben Tage, monatlich ab dem 5. des Monats, also höchstens 31 Tage
 */
const ETSY_ABSTAND_TAGE: Record<string, number> = { stuendlich: 1, taeglich: 1, woechentlich: 7, monatlich: 31 };

/** Abstand je Intervall in Tagen, wie `ABSTAND_TAGE` im Zeitplan von Amazon (amazon/zeitplan-regeln.ts) */
const AMAZON_ABSTAND_TAGE: Record<string, number> = { taeglich: 1, woechentlich: 7, vierzehntaegig: 14 };

/** Frist „Veraltet“ zum Rhythmus: Abstand plus sieben Tage; ein unbekannter Rhythmus fällt auf die Frist der übrigen Wege zurück */
const fristFuer = (abstaende: Record<string, number>, rhythmus: string): { veraltetNachTagen?: number } => {
  const abstand = abstaende[rhythmus];
  return abstand === undefined ? {} : { veraltetNachTagen: abstand + VERALTET_TAGE };
};

const aeltestes = (konten: readonly Konto[]) => [...konten].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())[0];

/** Konten, in die ein Anbieter seine Zahlungen schreibt: Zahlungsdienstleister dieses Anbieters, die zur Firma gehören */
const kontenVon = (provider: string, accounts: readonly Konto[]) =>
  accounts.filter((a) => a.purpose === "zahlungsdienstleister" && a.provider === provider && !a.excludedAt);

/**
 * Der Zugang von Etsy Payments, null ohne Verbindung. Er gehört dem ältesten Zahlungsdienstleister-Konto von Etsy, in das auch der
 * Abruf schreibt (etsy/import.ts). Der Stand ist der letzte Abruf ohne Fehler: Der Zeitplan setzt `lastSyncAt` auch nach einem
 * Fehlschlag, damit er erst nach einem Tag wieder versucht (etsy/sync.ts, runDueEtsySyncs). Ein offener Konflikt lehnt den Abruf
 * ab und steht dann auch in `lastError`; die Karte zeigt ihn als „Konflikt“ mit „Klären“, nicht als Fehlschlag (wie bei
 * anbieterZugaenge).
 */
export function etsyZugaenge(
  etsy: { rhythmus: string; lastSyncAt: Date | string | null; lastError: string | null; konflikt?: boolean } | null,
  accounts: readonly Konto[],
): KontoZugang[] {
  const konto = etsy && aeltestes(kontenVon("etsy", accounts));
  if (!etsy || !konto) return [];
  return [
    {
      bankAccountId: konto.id,
      art: "store",
      verbindungId: "etsy",
      weg: "Etsy",
      lastSyncAt: etsy.lastError ? null : etsy.lastSyncAt,
      fehler: etsy.konflikt ? null : etsy.lastError,
      ...fristFuer(ETSY_ABSTAND_TAGE, etsy.rhythmus),
    },
  ];
}

/**
 * Je aktives Amazon-Konto ein Zugang, denn Amazon kann mehrere Konten haben (je Marktplatz eines) und der Zeitplan holt für alle.
 * Der Stand ist die letzte Prüfung ohne Fehler (`lastCheckAt`, auch eine ohne neue Abrechnung). Ein ausgeschalteter Zeitplan
 * prüft nichts: Dann gibt es keinen Stand, und es bleibt bei sieben Tagen, damit Hinweis und Knopf zur Verbindung führen, wo
 * er sich einschalten lässt.
 */
export function amazonZugaenge(
  amazon: { intervall: string; aktiv: boolean; lastCheckAt: Date | string | null; lastError: string | null } | null,
  accounts: readonly Konto[],
): KontoZugang[] {
  if (!amazon) return [];
  return kontenVon("amazon", accounts).map((konto) => ({
    bankAccountId: konto.id,
    art: "store" as const,
    verbindungId: "amazon",
    weg: "Amazon",
    lastSyncAt: amazon.aktiv && !amazon.lastError ? amazon.lastCheckAt : null,
    fehler: amazon.lastError,
    ...(amazon.aktiv ? fristFuer(AMAZON_ABSTAND_TAGE, amazon.intervall) : {}),
  }));
}
