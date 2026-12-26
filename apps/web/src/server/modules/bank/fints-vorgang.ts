import { randomBytes } from "node:crypto";
import type { FintsAntwort, FintsWeiter } from "@haben/import";
import { alsAbruf } from "./abruf-sperre.ts";
import { BankError } from "./bank-error.ts";

/**
 * Laufende FinTS-Vorgänge zwischen zwei Anfragen des Browsers (#654): Verlangt die Bank eine TAN oder die Wahl des
 * TAN-Verfahrens, oder wählt die Person die Konten, wartet der Dialog mit der Bank, bis die Person antwortet. Der Dialog lebt im Client von lib-fints
 * (samt PIN im Speicher) und lässt sich nicht speichern; er bleibt deshalb nur im Prozess, höchstens zehn Minuten und
 * nur für die Person, die ihn begonnen hat. Danach beginnt man neu.
 */

/** So lange wartet ein Vorgang; Banken lassen eine TAN meist fünf Minuten gelten */
const LEBENSDAUER_MS = 10 * 60 * 1000;

export interface FintsEingabe {
  tan?: string;
  verfahren?: number;
  medium?: string;
  /** IBANs der Konten, die Haben übernimmt */
  konten?: string[];
}

export type FintsSchritt =
  /** verbindungId: die abgerufene Verbindung, auch nach dem Verbinden; fehlt, wenn es zu keinem Abruf kam */
  | { art: "fertig"; ok: boolean; meldung: string; hinweise: string[]; neu: number; verbindungId?: string }
  | { art: "verfahren"; vorgang: string; verfahren: { id: number; name: string; medien: string[] }[] }
  | { art: "konten"; vorgang: string; konten: { iban: string; name: string; gewaehlt: boolean }[] }
  | { art: "tan"; vorgang: string; text: string; entkoppelt: boolean; bild: string | null; hinweis: string | null };

interface Vorgang {
  actor: string;
  art: "tan" | "verfahren" | "konten";
  bis: number;
  weiter: (eingabe: FintsEingabe) => Promise<FintsSchritt>;
  /** Die Verbindung, die der Vorgang abruft; fehlt beim Verbinden */
  verbindungId?: string;
}

/** Auf globalThis wie in abruf-sperre.ts: Sonst sähe `vorgangOffen` einen Abruf nach Zeitplan nicht */
const KEY = Symbol.for("haben.fintsVorgaenge");
const store = globalThis as { [KEY]?: { vorgaenge: Map<string, Vorgang>; imGespraech: Set<symbol>; abgebrochen: Map<string, number> } };
store[KEY] ??= { vorgaenge: new Map(), imGespraech: new Set(), abgebrochen: new Map() };
/**
 * - `imGespraech`: Schritte, die gerade mit einer Bank sprechen.
 * - `abgebrochen`: TAN-Abfragen und bis wann sie gegolten hätten. In der App der Bank wartet die Freigabe womöglich noch.
 */
const { vorgaenge, imGespraech, abgebrochen } = store[KEY];

function aufraeumen(jetzt: number) {
  for (const [id, v] of vorgaenge) if (v.bis <= jetzt) vorgaenge.delete(id);
  for (const [id, bis] of abgebrochen) if (bis <= jetzt) abgebrochen.delete(id);
}

/** Führt einen Schritt mit der Bank aus; bis er fertig ist, gilt `vorgangOffen` */
export async function imDialog<T>(schritt: () => Promise<T>): Promise<T> {
  const kennung = Symbol("FinTS-Dialog");
  imGespraech.add(kennung);
  try {
    return await schritt();
  } finally {
    imGespraech.delete(kennung);
  }
}

/** Merkt sich die Fortsetzung und gibt die Kennung für den Browser zurück */
export function vorgangMerken(actor: string, art: Vorgang["art"], weiter: Vorgang["weiter"], jetzt = Date.now(), verbindungId?: string): string {
  aufraeumen(jetzt);
  const id = randomBytes(18).toString("base64url");
  vorgaenge.set(id, { actor, art, bis: jetzt + LEBENSDAUER_MS, weiter, verbindungId });
  // Auch wenn niemand fortsetzt oder abbricht (Fenster geschlossen): Client und PIN gehen nach der Lebensdauer
  setTimeout(() => vorgaenge.delete(id), LEBENSDAUER_MS).unref();
  return id;
}

/** Setzt einen Vorgang fort; jede Kennung gilt einmal, ein weiterer Schritt bekommt eine neue */
export async function vorgangFortsetzen(actor: string, id: string, eingabe: FintsEingabe, jetzt = Date.now()): Promise<FintsSchritt> {
  aufraeumen(jetzt);
  const vorgang = vorgaenge.get(id);
  if (!vorgang || vorgang.actor !== actor) throw new BankError("Der Vorgang ist abgelaufen oder unbekannt. Bitte neu beginnen.");
  if (vorgang.art === "tan" && eingabe.verfahren !== undefined) throw new BankError("Hier fehlt die TAN, kein TAN-Verfahren.");
  if (vorgang.art === "verfahren" && eingabe.verfahren === undefined) throw new BankError("Bitte ein TAN-Verfahren wählen.");
  // Vor dem Verbrauchen: Ohne Konto bleibt der Vorgang offen, und die Person wählt noch einmal
  if (vorgang.art === "konten" && !eingabe.konten?.length) throw new BankError("Wähle mindestens ein Konto.");
  vorgaenge.delete(id);
  const { verbindungId } = vorgang;
  const schritt = () => vorgang.weiter(eingabe);
  return imDialog(() => (verbindungId ? alsAbruf(verbindungId, schritt) : schritt()));
}

/** Wartet ein Abruf dieser Verbindung auf eine Person (außer `ausser`), etwa auf eine TAN? Höchstens, bis der Vorgang abläuft */
export function vorgangWartet(verbindungId: string, ausser?: string, jetzt = Date.now()): boolean {
  aufraeumen(jetzt);
  return [...vorgaenge.values()].some((v) => v.verbindungId === verbindungId && v.actor !== ausser);
}

/**
 * Spricht Haben gerade mit einer Bank, oder wartet eine auf die Person? Der Abruf eines KI-Assistenten hält dann still
 * (#3886): Eine zweite Anmeldung zählte bei falscher PIN als weiterer Fehlversuch und forderte womöglich eine zweite TAN an.
 */
export function vorgangOffen(jetzt = Date.now()): boolean {
  aufraeumen(jetzt);
  return vorgaenge.size + imGespraech.size + abgebrochen.size > 0;
}

/** Bricht einen Vorgang ab, etwa wenn die Person das Formular schließt */
export function vorgangVerwerfen(actor: string, id: string): void {
  const vorgang = vorgaenge.get(id);
  if (vorgang?.actor !== actor) return;
  vorgaenge.delete(id);
  if (vorgang.art === "tan") abgebrochen.set(id, vorgang.bis);
}

/** Bricht die wartenden Abrufe einer Verbindung ab, mit `actor` nur die dieser Person */
export function vorgaengeBeenden(verbindungId: string, actor?: string): void {
  for (const [id, v] of vorgaenge) if (v.verbindungId === verbindungId) vorgangVerwerfen(actor ?? v.actor, id);
}

/**
 * Die Bank kennt die Registrierungsnummer nicht: 9078 „Dialog abgebrochen – FinTS-Produkt ist nicht registriert“ nach der
 * Liste „FinTS Rückmeldungscodes“ der DK (Stand 03.02.2026, fints.org › Spezifikation). 9952 „Das Kundenprodukt wird nicht
 * unterstützt“ steht nicht in der Liste; damit lehnte eine echte Bank beim ersten Test (Speicherstadt/haben#1289) eine neue
 * Nummer ab, die sie noch nicht übernommen hatte. Die DK gibt neue Nummern etwa wöchentlich weiter, und die Banken
 * übernehmen sie nach Tagen bis Wochen (Hinweis der DK zur Registrierung, zitiert in Speicherstadt/haben#654).
 */
const PRODUKT_UNBEKANNT = [9078, 9952];

/** Text einer Ablehnung, bei bekannten Codes mit Erklärung */
export function fintsAblehnung(antwort: { meldung: string; codes: number[] }): string {
  if (!antwort.codes.some((code) => PRODUKT_UNBEKANNT.includes(code))) return antwort.meldung;
  return `${antwort.meldung} Die Bank kennt die Registrierungsnummer von Haben nicht oder noch nicht. Banken übernehmen eine neue Nummer erst Tage bis Wochen nach der Registrierung, jede Bank für sich. Ist FINTS_PRODUKT_ID gesetzt, gilt die Nummer von dort: prüfen, ob sie stimmt.`;
}

/** Was nach einer Antwort der Bank geschieht; ausfall bei Netz- oder Protokollfehlern in einer Fortsetzung */
export interface FintsFolge<T> {
  /** Die Verbindung, die der Dialog abruft; fehlt beim Verbinden */
  verbindungId?: string;
  weiter: (w: FintsWeiter) => Promise<FintsAntwort<T>>;
  fertig: (wert: T) => Promise<FintsSchritt>;
  abgelehnt: (meldung: string) => Promise<FintsSchritt>;
  ausfall: (error: unknown) => Promise<FintsSchritt>;
}

/**
 * Führt eine Antwort der Bank weiter: „ok“ geht an fertig, „abgelehnt“ an abgelehnt, „tan“ wird ein Schritt für den
 * Browser, dessen Fortsetzung die TAN (oder bei pushTAN nur die Bestätigung) an die Bank gibt. Steht die Freigabe in
 * der App noch aus, kommt dieselbe Anfrage mit einem Hinweis zurück.
 */
export async function mitTan<T>(actor: string, antwort: FintsAntwort<T>, folge: FintsFolge<T>, hinweis: string | null = null): Promise<FintsSchritt> {
  if (antwort.art === "ok") return folge.fertig(antwort.wert);
  if (antwort.art === "abgelehnt") return folge.abgelehnt(fintsAblehnung(antwort));
  const { anfrage } = antwort;
  const weiter: Vorgang["weiter"] = async ({ tan }) => {
    if (!anfrage.entkoppelt && !tan?.trim()) return mitTan(actor, antwort, folge, "Bitte die TAN eingeben.");
    let naechste: FintsAntwort<T>;
    try {
      naechste = await folge.weiter({ referenz: anfrage.referenz, tan: anfrage.entkoppelt ? undefined : tan?.trim() });
    } catch (error) {
      return folge.ausfall(error);
    }
    const ausstehend = naechste.art === "tan" && anfrage.entkoppelt ? "Noch nicht freigegeben. Bitte in der App der Bank bestätigen und dann weiter." : null;
    return mitTan(actor, naechste, folge, ausstehend);
  };
  const vorgang = vorgangMerken(actor, "tan", weiter, undefined, folge.verbindungId);
  return { art: "tan", vorgang, text: anfrage.text, entkoppelt: anfrage.entkoppelt, bild: anfrage.bild ?? null, hinweis };
}
