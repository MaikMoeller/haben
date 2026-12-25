import { PAYMENT_PROVIDERS } from "@haben/core";
import type { KartenStatus, Kontokarte } from "./kontenkarten.ts";

/*
 * Was zu einem Status eines Kontos zu tun ist (#1951): ein Knopf, der ihn löst, und der Satz im Hinweis unter der
 * Kartenleiste. Dieselbe Stelle für die Bankseite und die Seite Verbindungen, damit beide dasselbe anbieten.
 */

type Karte = Pick<Kontokarte, "name" | "status" | "zugang" | "fehler"> & Partial<Pick<Kontokarte, "ohneDatei" | "einrichten" | "externeQuelle">>;

/**
 * Was der Knopf zum Status tut: Konflikt klären, Zustimmung erneuern, Zugang ändern, abrufen, eine Datei importieren, die
 * Konten einer Zustimmung wählen (#2168), zur Verbindung eines Stores, von Etsy oder Amazon gehen (#2900, #3138), den
 * Abruf eines Stores einrichten oder einen Umsatz von Hand eintragen (#3940)
 */
export type Loesung = { art: "klaeren" | "erneuern" | "zugang" | "abrufen" | "datei" | "waehlen" | "store" | "einrichten" | "von-hand"; label: string };

const ERNEUERN: Loesung = { art: "erneuern", label: "Neu anmelden" };
const ZUGANG: Loesung = { art: "zugang", label: "Zugang ändern" };
const ABRUFEN: Loesung = { art: "abrufen", label: "Jetzt abrufen" };
const DATEI: Loesung = { art: "datei", label: "Datei importieren" };
const EINRICHTEN: Loesung = { art: "einrichten", label: "Abruf einrichten" };
const VON_HAND: Loesung = { art: "von-hand", label: "Umsatz eintragen …" };
const WAEHLEN: Loesung = { art: "waehlen", label: "Konten wählen" };
/**
 * App Store, Google Play, Etsy Payments und Amazon rufen selbst ab; am Konto gibt es nichts zu tun, die Verbindung steht unter
 * Einstellungen › Bank
 */
const STORE: Loesung = { art: "store", label: "Zur Store-Verbindung" };
const MARKTPLATZ: Loesung = { art: "store", label: "Zur Verbindung" };

/** Anker des Abschnitts unter Einstellungen › Bank, in dem die Verbindung eines Zugangs der Art „store“ steht (`verbindungId`) */
export const verbindungsAnker = (verbindungId: string): "stores" | "etsy" | "amazon" =>
  verbindungId === "etsy" || verbindungId === "amazon" ? verbindungId : "stores";

/** Der Knopf zur Verbindung: „Zur Store-Verbindung“ bei App Store und Google Play, sonst „Zur Verbindung“ */
const zurVerbindung = (verbindungId: string): Loesung => (verbindungsAnker(verbindungId) === "stores" ? STORE : MARKTPLATZ);

/** Status einer Zustimmung bei Enable Banking, deren Konten noch nicht gewählt sind (#2168) */
export const WAHL_OFFEN = "Wahl offen";

/**
 * Status der Zeile einer Zustimmung bei Enable Banking ohne Konto in Haben, wie bei den Karten; null zeigt „Aktiv“. Abgelaufen
 * ist auch eine offene Wahl nach dem Ablauf der Zustimmung (#2168)
 */
export function statusOhneKonto(status: string): KartenStatus | null {
  if (status === "wahl") return { text: WAHL_OFFEN, tone: "warn", emphasis: "notice", detail: null };
  if (status === "abgelaufen") return { text: "Abgelaufen", tone: "warn", emphasis: "urgent", detail: null };
  if (status === "fehler") return { text: "Fehlgeschlagen", tone: "danger", emphasis: "urgent", detail: null };
  return null;
}

/**
 * Knopf zum Status, null ohne Status. Bei Enable Banking erneuert eine neue Anmeldung bei der Bank die Zustimmung; bei
 * FinTS und den Zahlungsdienstleistern steht der Zugang in Haben und wird dort geändert; bei einem Store, Etsy oder Amazon
 * (#2900, #3138) führt der Knopf zu dessen Verbindung, einen Abruf am Konto gibt es nicht. „Datei importieren“ gibt es nur,
 * wo Haben eine Datei annimmt; sonst führt der Knopf zur Einrichtung des Stores oder zum Eintragen von Hand. Liefert eine
 * externe Quelle die Umsätze, gibt es am Konto nichts zu tun (#3940)
 */
export function loesungFuer(karte: Pick<Karte, "status" | "zugang" | "ohneDatei" | "einrichten" | "externeQuelle">): Loesung | null {
  const { status, zugang } = karte;
  if (!status) return null;
  const bank = zugang?.art === "enablebanking";
  const store = zugang?.art === "store" ? zurVerbindung(zugang.verbindungId) : null;
  switch (status.text) {
    case "Konflikt":
      return { art: "klaeren", label: "Klären" };
    case "Freigabe nötig":
      return ABRUFEN;
    case WAHL_OFFEN:
      return WAEHLEN;
    case "Veraltet":
      if (store) return store;
      if (zugang) return ABRUFEN;
      if (karte.externeQuelle) return null;
      if (karte.einrichten) return EINRICHTEN;
      return karte.ohneDatei ? VON_HAND : DATEI;
    default:
      // Fehlgeschlagen, Abgelaufen, Läuft ab
      return store ?? (bank ? ERNEUERN : ZUGANG);
  }
}

/** Name des Anbieters eines Zugangs der Art „store“ („App Store“, „Etsy Payments“); `verbindungId` ist der Anbieter des Kontos */
const storeName = (verbindungId: string): string => PAYMENT_PROVIDERS[verbindungId as keyof typeof PAYMENT_PROVIDERS]?.label ?? verbindungId;

/** Der Anbieter im Satz, außer das Konto heißt schon so („Google Play: Der letzte Abruf …“); mit führendem Leerzeichen */
const mitStore = (karte: Pick<Karte, "name">, store: string, praeposition: "bei" | "von") => (karte.name.includes(store) ? "" : ` ${praeposition} ${store}`);

/** Hängt einen Punkt an, wenn der Satz keinen Schlusspunkt hat */
const mitPunkt = (satz: string) => (/[.!?]$/.test(satz) ? satz : `${satz}.`);

/** Was bei „Veraltet“ zu tun ist, wenn keine Store-Verbindung besteht */
function wasTun(karte: Karte): string {
  if (karte.zugang) return "Ruf das Konto neu ab.";
  if (karte.externeQuelle) return "Die Umsätze liefert eine externe Quelle. Prüfe den Dienst.";
  if (karte.einrichten) return "Richte den Abruf ein.";
  return karte.ohneDatei ? "Trag neue Umsätze von Hand ein." : "Importiere eine neuere Datei oder verbinde das Konto.";
}

/** Satz im Hinweis zum gewählten Konto, ohne den Namen des Kontos davor */
export function hinweisText(karte: Karte): string {
  const { status, zugang } = karte;
  if (!status) return "";
  const wer = zugang?.art === "enablebanking" ? "Die Zustimmung bei der Bank" : "Der Zugang";
  const store = zugang?.art === "store" ? storeName(zugang.verbindungId) : null;
  const pruefen = zugang?.art === "store" && verbindungsAnker(zugang.verbindungId) === "stores" ? "Prüfe die Store-Verbindung." : "Prüfe die Verbindung.";
  switch (status.text) {
    case "Fehlgeschlagen":
      // FinTS, die Zahlungsdienstleister und die Stores schreiben „Abruf fehlgeschlagen: …“ an die Verbindung; das steht hier schon
      if (store) {
        const grund = karte.fehler?.replace(/^Abruf fehlgeschlagen:\s*/, "");
        return `Der letzte Abruf${mitStore(karte, store, "bei")} ist fehlgeschlagen${grund ? `: ${mitPunkt(grund)}` : "."} ${pruefen}`;
      }
      return karte.fehler
        ? `Der letzte Abruf ist fehlgeschlagen: ${karte.fehler.replace(/^Abruf fehlgeschlagen:\s*/, "")}`
        : "Der letzte Abruf ist fehlgeschlagen.";
    case "Abgelaufen":
      return `${wer} ist abgelaufen. Bis du ${zugang?.art === "enablebanking" ? "sie" : "ihn"} erneuerst, ruft Haben nichts mehr ab.`;
    case "Läuft ab":
      return `${wer} läuft ${status.detail ?? "bald"} ab. Danach ruft Haben nichts mehr ab.`;
    case "Freigabe nötig":
      return "Die Bank wartet auf eine Freigabe, etwa eine TAN.";
    case WAHL_OFFEN:
      return "Die Bank hat die Konten freigegeben. Haben ruft ab, sobald du gewählt hast, welche es übernimmt.";
    case "Konflikt":
      return `Der Abruf liefert ${status.detail ?? "Umsätze"} anders als beim ersten Mal. Bis du entscheidest, übernimmt Haben davon nichts.`;
    case "Veraltet":
      // Das Datum endet mit einem Punkt („13.11.“), der zugleich den Satz beendet
      if (store) return `Der letzte Stand ist vom ${status.detail} Haben hat seitdem nichts${mitStore(karte, store, "von")} abgerufen. ${pruefen}`;
      return `Der letzte Stand ist vom ${status.detail} ${wasTun(karte)}`;
    default:
      return status.detail ? `${status.text}: ${status.detail}` : status.text;
  }
}

/** Hinweis bei „Alle Konten“: welche Konten einen Status haben, das Dringendste zuerst; null, wenn keins */
export function sammelHinweis(karten: readonly Karte[]): string | null {
  const mitStatus = nachDringlichkeit(karten.filter((k) => k.status));
  if (mitStatus.length === 0) return null;
  const liste = new Intl.ListFormat("de").format(mitStatus.map((k) => `${k.name} (${k.status!.text})`));
  return mitStatus.length === 1 ? `Ein Konto braucht dich: ${liste}.` : `${mitStatus.length} Konten brauchen dich: ${liste}.`;
}

/** Rang eines Status: fehlgeschlagen vor dringend vor Hinweis, ohne Status zuletzt */
function rang(k: Pick<Karte, "status">): number {
  if (!k.status) return 3;
  if (k.status.tone === "danger") return 0;
  return k.status.emphasis === "urgent" ? 1 : 2;
}

/** Zeilen mit Problem zuerst, das Dringendste oben; sonst bleibt die Reihenfolge */
export function nachDringlichkeit<T extends Pick<Karte, "status">>(karten: readonly T[]): T[] {
  return karten
    .map((k, i) => ({ k, i }))
    .sort((a, b) => rang(a.k) - rang(b.k) || a.i - b.i)
    .map(({ k }) => k);
}

/** IBAN kurz für eine Zeile: Land und Prüfziffer, dann die letzten vier Ziffern („DE12 …4567“) */
export function ibanKurz(iban: string | null): string | null {
  if (!iban) return null;
  const klar = iban.replace(/\s+/g, "");
  // Kein Buchungsjahr: die ersten vier Stellen der IBAN (Gruppierung)
  return `${klar.slice(0, 4)} …${klar.slice(-4)}`;
}
