import { type Instanz, instanzen } from "./instanzen.ts";
import type { Kontext } from "./kontext.ts";

/** Spalten mit fester Breite wie printf '%-20s %-32s …' */
export function spalten(werte: string[], breiten: number[]): string {
  return werte.map((w, i) => (i < breiten.length ? w.padEnd(breiten[i] ?? 0) : w)).join(" ");
}

/** Zeilen einer Tabelle: jede Spalte so breit wie ihr längster Wert, die letzte ohne Auffüllen */
export function tabelle(zeilen: string[][]): string[] {
  const breiten = (zeilen[0] ?? []).slice(0, -1).map((_, i) => Math.max(...zeilen.map((z) => (z[i] ?? "").length)));
  return zeilen.map((z) => spalten(z, breiten));
}

/** Nur die öffentlichen Angaben, nie die .env mit den Schlüsseln. */
export function eintrag(i: Instanz) {
  return { name: i.name, domain: i.env.get("DOMAIN") ?? "", verzeichnis: i.dir };
}

/** liste: Name, Domain und Verzeichnis */
export async function liste(k: Kontext): Promise<void> {
  const liste = (await instanzen(k.basis)).map(eintrag);
  if (k.json) return k.json({ instanzen: liste });
  for (const i of liste) k.aus(spalten([i.name, i.domain, i.verzeichnis], [20, 32]));
}
