import { BankError } from "./bank-error.ts";

/*
 * Je Verbindung läuft höchstens ein Abruf (#4046), gleich ob FinTS, Enable Banking oder Vivid und ob von Hand, nach Zeitplan
 * oder über einen KI-Assistenten: Zwei Anmeldungen zugleich verlangen bei FinTS womöglich zwei Freigaben und zählen bei
 * falscher PIN doppelt. Die Sperre steht nur im Speicher und ist nach einem Neustart frei. Auf globalThis, weil Nitro-Plugin
 * (Zeitplan) und SSR-Bundle (Server Functions) je eine Kopie dieser Datei haben (wie db/actor.ts).
 */

const KEY = Symbol.for("haben.bankabrufe");
const store = globalThis as { [KEY]?: Set<{ verbindungId: string }> };
store[KEY] ??= new Set();
const laufende = store[KEY];

/** Spricht Haben für diese Verbindung gerade mit der Bank? Einen FinTS-Abruf, der auf die Person wartet, kennt `vorgangWartet` */
export const abrufLaeuft = (verbindungId: string): boolean => [...laufende].some((l) => l.verbindungId === verbindungId.toLowerCase());

/** Zählt als laufender Abruf, bis er fertig ist, auch neben einem anderen: der erste nach „Zugang ändern“ und die Schritte nach einer TAN */
export async function alsAbruf<T>(verbindungId: string, abruf: () => Promise<T>): Promise<T> {
  // Postgres findet eine UUID auch in Großbuchstaben, die Sperre also auch
  const lauf = { verbindungId: verbindungId.toLowerCase() };
  laufende.add(lauf);
  try {
    return await abruf();
  } finally {
    laufende.delete(lauf);
  }
}

/** Ergebnis des Verbindens, wenn der tägliche Abruf die Verbindung schon vor dem ersten Abruf genommen hat */
export const SCHON_IM_ABRUF = "Gerade läuft schon ein Abruf, hole die Umsätze danach mit „Jetzt abrufen“.";

/** Führt den Abruf nur aus, wenn für die Verbindung keiner läuft; ein abgewiesener steht nicht im Abrufprotokoll */
export async function einzelnerAbruf<T>(verbindungId: string, abruf: () => Promise<T>): Promise<T> {
  if (abrufLaeuft(verbindungId)) throw new BankError("Diese Verbindung wird gerade abgerufen. Versuche es gleich noch einmal.");
  return alsAbruf(verbindungId, abruf);
}
