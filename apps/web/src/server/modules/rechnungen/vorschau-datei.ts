import { createHash } from "node:crypto";

/*
 * Die Datei, aus der „So wird gebucht“ rechnet (#3743) und deren Seiten die Vorschau daneben zeigt (#3753): Der Browser
 * schickt das PDF einmal, danach nur noch seine Kennung.
 * Gemerkt im Speicher des Servers, höchstens HOECHSTENS Dateien und jede MERKEN_MS ab der letzten Benutzung; fehlt sie
 * (Neustart, verdrängt, abgelaufen), schickt der Browser sie neu. Nichts davon wird gespeichert.
 */

export type VorschauDatei = { bytes: Uint8Array; filename: string; mimeType: string };

const HOECHSTENS = 3;
const MERKEN_MS = 15 * 60_000;

type Speicher = Map<string, { datei: VorschauDatei; ablauf: NodeJS.Timeout }>;

// Server Functions und API-Routen können in getrennten Nitro-Bundles liegen (wie pdf-dienst.ts)
const SPEICHER = Symbol.for("haben.vorschau-datei");
const prozessweit = globalThis as { [SPEICHER]?: Speicher };
prozessweit[SPEICHER] ??= new Map();
/** In der Reihenfolge der Benutzung, die älteste zuerst */
const dateien = prozessweit[SPEICHER];

function vergessen(kennung: string) {
  clearTimeout(dateien.get(kennung)?.ablauf);
  dateien.delete(kennung);
}

function behalten(kennung: string, datei: VorschauDatei) {
  vergessen(kennung);
  dateien.set(kennung, { datei, ablauf: setTimeout(() => vergessen(kennung), MERKEN_MS).unref() });
  if (dateien.size > HOECHSTENS) vergessen(dateien.keys().next().value!);
}

export function merkeVorschauDatei(datei: VorschauDatei): string {
  const kennung = createHash("sha256").update(datei.bytes).digest("hex");
  behalten(kennung, datei);
  return kennung;
}

export function vorschauDatei(kennung: string): VorschauDatei | undefined {
  const datei = dateien.get(kennung)?.datei;
  if (datei) behalten(kennung, datei);
  return datei;
}
